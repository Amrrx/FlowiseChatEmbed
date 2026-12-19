import { createSignal, createEffect, For, onMount, Show, mergeProps, on, createMemo, onCleanup, untrack } from 'solid-js';
import { fetchQuickActions, QuickAction, QuickActionIdentity } from '@/api/quickActions';
import { downloadPipelineResult, PIPELINE_DOWNLOAD_ACTION_ID, PipelineError, ReportFollowup } from '@/api/pipeline';
import { useReports } from './reports/useReports';
import { ReportsPanel, ReportsIcon } from './reports/ReportsPanel';
import { SuggestedActions } from './SuggestedActions';
import {
  sendMessageQuery,
  upsertVectorStoreWithFormData,
  isStreamAvailableQuery,
  IncomingInput,
  getChatbotConfig,
  FeedbackRatingType,
  createAttachmentWithFormData,
  generateTTSQuery,
  abortTTSQuery,
} from '@/queries/sendMessageQuery';
import { TextInput } from './inputs/textInput';
import { GuestBubble } from './bubbles/GuestBubble';
import { BotBubble } from './bubbles/BotBubble';
import { LoadingBubble } from './bubbles/LoadingBubble';
import { StarterPromptBubble } from './bubbles/StarterPromptBubble';
import { localExpiresAt, resolveOutcomeAction } from './bubbles/confirmCardState';
import {
  BotMessageTheme,
  FooterTheme,
  TextInputTheme,
  UserMessageTheme,
  FeedbackTheme,
  DisclaimerPopUpTheme,
  DateTimeToggleTheme,
} from '@/features/bubble/types';
import { Badge } from './Badge';
import { Popup, DisclaimerPopup } from '@/features/popup';
import { Avatar } from '@/components/avatars/Avatar';
import { DeleteButton, SendButton } from '@/components/buttons/SendButton';
import { FilePreview } from '@/components/inputs/textInput/components/FilePreview';
import { CircleDotIcon, SparklesIcon, TrashIcon } from './icons';
import { CancelButton } from './buttons/CancelButton';
import { cancelAudioRecording, startAudioRecording, stopAudioRecording } from '@/utils/audioRecording';
import { LeadCaptureBubble } from '@/components/bubbles/LeadCaptureBubble';
import { getLocalStorageChatflow, setLocalStorageChatflow, setCookie, getCookie } from '@/utils';
import { getOrCreateSessionId, resetSessionId } from '@/session/chatSession';
import { cloneDeep } from 'lodash';
import { FollowUpPromptBubble } from '@/components/bubbles/FollowUpPromptBubble';
import { fetchEventSource, EventStreamContentType } from '@microsoft/fetch-event-source';
import { useChatbotBridge } from '@/bridge/useChatbotBridge';
import { buildPromptFromEvent } from '@/bridge/promptTemplates';
import { extractCommands } from '@/bridge/commandExtractor';
import { parseAGUIEvent } from '@/agui';
import type { CardData, CardAction, CardInteraction, SelectionOption, TaskLockData, ToolCallData } from '@/agui/types';
import type { StreamEvent } from '@/agui/stream';
import { useAgUiStream } from '@/agui/useAgUiStream';
import { ConfirmCardBubble } from './bubbles/ConfirmCardBubble';
import { ChartCardBubble } from './bubbles/ChartCardBubble';
import { EntityCardBubble } from './bubbles/EntityCardBubble';
import { SelectionCardBubble } from './bubbles/SelectionCardBubble';
import { BulkCardBubble } from './bubbles/BulkCardBubble';
import { ProgressCardBubble } from './bubbles/ProgressCardBubble';
import { ToolCallBubble } from './bubbles/ToolCallBubble';
import { NotificationBubble } from './bubbles/NotificationBubble';
import { NotificationSummaryCard } from './bubbles/NotificationSummaryCard';
import { AnnouncementsButton, AnnouncementsController } from './AnnouncementsButton';
import { HeaderMenu, SwitchableLayout } from './HeaderMenu';
import type { HeaderTheme, QuickActionsTheme } from '@/features/bubble/types';
import type { Notification } from '@/api/notifications';
import { markNotificationsRead } from '@/api/notifications';

export type FileEvent<T = EventTarget> = {
  target: T;
};

export type FormEvent<T = EventTarget> = {
  preventDefault: () => void;
  currentTarget: T;
};

type IUploadConstraits = {
  fileTypes: string[];
  maxUploadSize: number;
};

export type UploadsConfig = {
  imgUploadSizeAndTypes: IUploadConstraits[];
  fileUploadSizeAndTypes: IUploadConstraits[];
  isImageUploadAllowed: boolean;
  isSpeechToTextEnabled: boolean;
  isRAGFileUploadAllowed: boolean;
};

type FilePreviewData = string | ArrayBuffer;

type FilePreview = {
  data: FilePreviewData;
  mime: string;
  name: string;
  preview: string;
  type: string;
};

type messageType =
  | 'apiMessage'
  | 'userMessage'
  | 'usermessagewaiting'
  | 'leadCaptureMessage'
  | 'cardMessage'
  | 'toolCallMessage'
  | 'notification'
  | 'notificationSummary'
  | 'compactionDivider';
type ExecutionState = 'INPROGRESS' | 'FINISHED' | 'ERROR' | 'TERMINATED' | 'TIMEOUT' | 'STOPPED';

export type IAgentReasoning = {
  agentName?: string;
  messages?: string[];
  usedTools?: any[];
  artifacts?: FileUpload[];
  sourceDocuments?: any[];
  instructions?: string;
  nextAgent?: string;
};

export type IAction = {
  id?: string;
  data?: any;
  elements?: Array<{
    type: string;
    label: string;
  }>;
  mapping?: {
    approve: string;
    reject: string;
    toolCalls: any[];
  };
};

export type FileUpload = Omit<FilePreview, 'preview'>;

export type AgentFlowExecutedData = {
  nodeLabel: string;
  nodeId: string;
  data: any;
  previousNodeIds: string[];
  status?: ExecutionState;
};

export type MessageType = {
  messageId?: string;
  reportMessageId?: string;
  reportRunId?: string;
  reportScope?: string;
  restartConversation?: boolean;
  message: string;
  type: messageType;
  sourceDocuments?: any;
  fileAnnotations?: any;
  fileUploads?: Partial<FileUpload>[];
  artifacts?: Partial<FileUpload>[];
  agentReasoning?: IAgentReasoning[];
  execution?: any;
  agentFlowEventStatus?: string;
  agentFlowExecutedData?: any;
  usedTools?: any[];
  action?: IAction | null;
  rating?: FeedbackRatingType;
  id?: string;
  followUpPrompts?: string;
  dateTime?: string;
  card?: CardData;
  toolCalls?: ToolCallData[];
};

// Cards whose state is final when shown survive a page reload. Live or interactive cards
// (progress, bulk progress, confirm, selection) depended on the page's event stream.
const RESTORABLE_CARD_TYPES: CardData['type_id'][] = ['entity', 'bulk_summary'];

const isPipelineCard = (message: MessageType): boolean => message.card?.data?.entity_type === 'pipeline_result';
const isRestorableMessage = (message: MessageType): boolean =>
  !isPipelineCard(message) && (message.type !== 'cardMessage' || (!!message.card && RESTORABLE_CARD_TYPES.includes(message.card.type_id)));

type IUploads = {
  data: FilePreviewData;
  type: string;
  name: string;
  mime: string;
}[];

type observerConfigType = (accessor: string | boolean | object | MessageType[]) => void;
export type observersConfigType = Record<'observeUserInput' | 'observeLoading' | 'observeMessages', observerConfigType>;

export type AutoMessageConfig = {
  enabled?: boolean;
  message?: string;
};

export type BotProps = {
  chatflowid: string;
  apiHost?: string;
  protocol?: 'legacy' | 'ag-ui';
  apiPath?: string;
  agentId?: string;
  onRequest?: (request: RequestInit) => Promise<void>;
  chatflowConfig?: Record<string, unknown>;
  backgroundColor?: string;
  showWelcomeMessage?: boolean;
  welcomeMessage?: string;
  errorMessage?: string;
  botMessage?: BotMessageTheme;
  userMessage?: UserMessageTheme;
  textInput?: TextInputTheme;
  feedback?: FeedbackTheme;
  poweredByTextColor?: string;
  badgeBackgroundColor?: string;
  bubbleBackgroundColor?: string;
  bubbleTextColor?: string;
  showTitle?: boolean;
  showAgentMessages?: boolean;
  title?: string;
  title_rtl?: string;
  titleAvatarSrc?: string;
  titleTextColor?: string;
  titleBackgroundColor?: string;
  formBackgroundColor?: string;
  formTextColor?: string;
  fontSize?: number;
  isFullPage?: boolean;
  // Flattens the window's top corners without adopting full-page behaviour
  // (which also suppresses the disclaimer's deny button and halves audio previews).
  squareCorners?: boolean;
  titleHeight?: number; // px; falls back to the stylesheet's 56px when unset
  cornerRadius?: number; // px; top corner radius when not square, defaults to 20
  header?: HeaderTheme;
  quickActionsTheme?: QuickActionsTheme;
  currentLayout?: SwitchableLayout;
  onSwitchLayout?: (layout: SwitchableLayout) => void;
  // Renders the close button inside the title bar instead of the bubble's own overlay.
  showCloseInTitle?: boolean;
  footer?: FooterTheme;
  sourceDocsTitle?: string;
  observersConfig?: observersConfigType;
  starterPrompts?: string[] | Record<string, { prompt: string }>;
  starterPromptFontSize?: number;
  clearChatOnReload?: boolean;
  disclaimer?: DisclaimerPopUpTheme;
  dateTimeToggle?: DateTimeToggleTheme;
  renderHTML?: boolean;
  autoMessage?: AutoMessageConfig;
  closeBot?: () => void;
  streamConnected?: boolean;
  notifications?: () => Notification[];
  initialUnread?: () => Notification[];
  unreadCount?: number;
  setUnreadCount?: (fn: (prev: number) => number) => void;
  registerStreamHandler?: (handler: (event: StreamEvent) => void) => () => void;
  overlayMount?: () => HTMLElement | undefined;
  announceController?: AnnouncementsController;
  chatOpened?: () => boolean;
  refreshUnread?: () => Promise<void>;
  pendingBotMessages?: () => StreamEvent[];
  consumePendingBotMessages?: () => StreamEvent[];
};

export type LeadsConfig = {
  status: boolean;
  title?: string;
  name?: boolean;
  email?: boolean;
  phone?: boolean;
  successMessage?: string;
};

const defaultWelcomeMessage = 'Hi there! How can I help?';

/*const sourceDocuments = [
    {
        "pageContent": "I know some are talking about "living with COVID-19". Tonight – I say that we will never just accept living with COVID-19. \r\n\r\nWe will continue to combat the virus as we do other diseases. And because this is a virus that mutates and spreads, we will stay on guard. \r\n\r\nHere are four common sense steps as we move forward safely.  \r\n\r\nFirst, stay protected with vaccines and treatments. We know how incredibly effective vaccines are. If you're vaccinated and boosted you have the highest degree of protection. \r\n\r\nWe will never give up on vaccinating more Americans. Now, I know parents with kids under 5 are eager to see a vaccine authorized for their children. \r\n\r\nThe scientists are working hard to get that done and we'll be ready with plenty of vaccines when they do. \r\n\r\nWe're also ready with anti-viral treatments. If you get COVID-19, the Pfizer pill reduces your chances of ending up in the hospital by 90%.",
        "metadata": {
          "source": "blob",
          "blobType": "",
          "loc": {
            "lines": {
              "from": 450,
              "to": 462
            }
          }
        }
    },
    {
        "pageContent": "sistance,  and  polishing  [65].  For  instance,  AI  tools  generate\nsuggestions based on inputting keywords or topics. The tools\nanalyze  search  data,  trending  topics,  and  popular  queries  to\ncreate  fresh  content.  What's  more,  AIGC  assists  in  writing\narticles and posting blogs on specific topics. While these tools\nmay not be able to produce high-quality content by themselves,\nthey can provide a starting point for a writer struggling with\nwriter's block.\nH.  Cons of AIGC\nOne of the main concerns among the public is the potential\nlack  of  creativity  and  human  touch  in  AIGC.  In  addition,\nAIGC sometimes lacks a nuanced understanding of language\nand context, which may lead to inaccuracies and misinterpre-\ntations. There are also concerns about the ethics and legality\nof using AIGC, particularly when it results in issues such as\ncopyright  infringement  and  data  privacy.  In  this  section,  we\nwill discuss some of the disadvantages of AIGC (Table IV).",
        "metadata": {
          "source": "blob",
          "blobType": "",
          "pdf": {
            "version": "1.10.100",
            "info": {
              "PDFFormatVersion": "1.5",
              "IsAcroFormPresent": false,
              "IsXFAPresent": false,
              "Title": "",
              "Author": "",
              "Subject": "",
              "Keywords": "",
              "Creator": "LaTeX with hyperref",
              "Producer": "pdfTeX-1.40.21",
              "CreationDate": "D:20230414003603Z",
              "ModDate": "D:20230414003603Z",
              "Trapped": {
                "name": "False"
              }
            },
            "metadata": null,
            "totalPages": 17
          },
          "loc": {
            "pageNumber": 8,
            "lines": {
              "from": 301,
              "to": 317
            }
          }
        }
    },
    {
        "pageContent": "Main article: Views of Elon Musk",
        "metadata": {
          "source": "https://en.wikipedia.org/wiki/Elon_Musk",
          "loc": {
            "lines": {
              "from": 2409,
              "to": 2409
            }
          }
        }
    },
    {
        "pageContent": "First Name: John\nLast Name: Doe\nAddress: 120 jefferson st.\nStates: Riverside\nCode: NJ\nPostal: 8075",
        "metadata": {
          "source": "blob",
          "blobType": "",
          "line": 1,
          "loc": {
            "lines": {
              "from": 1,
              "to": 6
            }
          }
        }
    },
]*/

const defaultBackgroundColor = '#ffffff';
const defaultTextColor = '#303235';
const defaultTitleBackgroundColor = '#00B8D9';

/* FeedbackDialog component - for collecting user feedback */
const FeedbackDialog = (props: {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: () => void;
  feedbackValue: string;
  setFeedbackValue: (value: string) => void;
}) => {
  return (
    <Show when={props.isOpen}>
      <div class="fixed inset-0 rounded-lg flex items-center justify-center backdrop-blur-sm z-50" style={{ background: 'rgba(0, 0, 0, 0.4)' }}>
        <div class="p-6 rounded-lg shadow-lg max-w-md w-full text-center mx-4 font-sans" style={{ background: 'white', color: 'black' }}>
          <h2 class="text-xl font-semibold mb-4 flex justify-center items-center">Your Feedback</h2>

          <textarea
            class="w-full p-2 border border-gray-300 rounded-md mb-4"
            rows={4}
            placeholder="Please provide your feedback..."
            value={props.feedbackValue}
            onInput={(e) => props.setFeedbackValue(e.target.value)}
          />

          <div class="flex justify-center space-x-4">
            <button
              class="font-bold py-2 px-6 rounded focus:outline-none focus:shadow-outline"
              style={{ background: '#ef4444', color: 'white' }}
              onClick={props.onClose}
            >
              Cancel
            </button>
            <button
              class="font-bold py-2 px-6 rounded focus:outline-none focus:shadow-outline"
              style={{ background: '#3b82f6', color: 'white' }}
              onClick={props.onSubmit}
            >
              Submit
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
};

/* LoaderOverlay component - for showing loading state during auto message */
const LoaderOverlay = (props: { themeColor?: string; isVisible: boolean }) => {
  const loadingTexts = [
    'Synthesizing',
    'Collating',
    'Marshaling',
    'Distilling',
    'Parsing',
    'Cogitating',
    'Ruminating',
    'Calibrating',
    'Orchestrating',
    'Formulating',
    'Concatenating',
    'Aggregating',
    'Convening',
    'Curating',
    'Extrapolating',
  ];

  const randomText = loadingTexts[Math.floor(Math.random() * loadingTexts.length)];
  const themeColor = props.themeColor || '#00B8D9';

  const hexToRgb = (hex: string) => {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result
      ? {
          r: parseInt(result[1], 16),
          g: parseInt(result[2], 16),
          b: parseInt(result[3], 16),
        }
      : { r: 0, g: 184, b: 217 };
  };

  const rgb = hexToRgb(themeColor);
  const themeRgb = `${rgb.r}, ${rgb.g}, ${rgb.b}`;

  return (
    <div
      class={`absolute inset-0 flex items-center justify-center z-50 ${props.isVisible ? 'loader-fade-in' : 'loader-fade-out'}`}
      style={{
        background: 'rgba(0, 0, 0, 0.2)',
        'backdrop-filter': 'blur(2px)',
        '-webkit-backdrop-filter': 'blur(2px)',
        'border-radius': '20px',
        overflow: 'hidden',
      }}
    >
      <div class="flex flex-col items-center gap-5">
        <style>{`
          @keyframes loader-fade-in {
            from {
              opacity: 0;
            }
            to {
              opacity: 1;
            }
          }

          @keyframes loader-fade-out {
            from {
              opacity: 1;
            }
            to {
              opacity: 0;
            }
          }

          @keyframes pulse-glow {
            0%, 100% {
              opacity: 0.5;
              transform: scale(0.9);
            }
            50% {
              opacity: 1;
              transform: scale(1.25);
            }
          }

          @keyframes gradient-shift {
            0%, 100% {
              background-position: 0% 50%;
            }
            50% {
              background-position: 100% 50%;
            }
          }

          @keyframes text-pulse {
            0%, 100% {
              opacity: 0.75;
              transform: translateY(0);
            }
            50% {
              opacity: 1;
              transform: translateY(-2px);
            }
          }

          @keyframes logo-fade {
            0%, 100% {
              opacity: 0.45;
              transform: translateY(0) scale(1);
            }
            50% {
              opacity: 0.75;
              transform: translateY(-3px) scale(1.03);
            }
          }

          @keyframes container-float {
            0%, 100% {
              transform: translateY(0);
              box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15),
                          0 0 0 1px rgba(255, 255, 255, 0.15) inset;
            }
            50% {
              transform: translateY(-5px);
              box-shadow: 0 12px 32px rgba(0, 0, 0, 0.2),
                          0 0 0 1px rgba(255, 255, 255, 0.2) inset,
                          0 0 40px rgba(${themeRgb}, 0.1);
            }
          }

          .loader-fade-in {
            animation: loader-fade-in 0.3s ease-out;
          }

          .loader-fade-out {
            animation: loader-fade-out 0.4s ease-in forwards;
          }

          .loader-container {
            background: rgba(255, 255, 255, 0.12);
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            border: 1px solid rgba(255, 255, 255, 0.25);
            border-radius: 20px;
            padding: 32px 48px;
            animation: container-float 4s ease-in-out infinite;
            will-change: transform, box-shadow;
          }

          .pulse-dot-enhanced {
            width: 16px;
            height: 16px;
            border-radius: 50%;
            background: linear-gradient(135deg, ${themeColor}, ${themeColor}dd, ${themeColor}aa);
            background-size: 200% 200%;
            animation: pulse-glow 1.6s ease-in-out infinite, gradient-shift 3s ease infinite;
            box-shadow: 0 0 20px ${themeColor}66,
                        0 0 40px ${themeColor}33,
                        0 4px 12px rgba(0, 0, 0, 0.2);
            will-change: transform, opacity;
          }

          .pulse-dot-enhanced:nth-child(2) {
            animation-delay: 0.2s;
          }

          .pulse-dot-enhanced:nth-child(3) {
            animation-delay: 0.4s;
          }

          .loader-text {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            font-size: 16px;
            font-weight: 500;
            letter-spacing: 0.5px;
            color: rgba(255, 255, 255, 0.95);
            text-shadow: 0 2px 8px rgba(0, 0, 0, 0.3),
                         0 0 20px rgba(${themeRgb}, 0.3);
            animation: text-pulse 2s ease-in-out infinite;
            will-change: transform, opacity;
          }

          .loader-logo {
            width: 52px;
            height: 52px;
            opacity: 0.5;
            filter: brightness(0) invert(1) drop-shadow(0 2px 6px rgba(0, 0, 0, 0.2));
            animation: logo-fade 3s ease-in-out infinite;
            will-change: transform, opacity;
          }
        `}</style>

        <div class="loader-container">
          <div class="flex gap-3">
            <div class="pulse-dot-enhanced" />
            <div class="pulse-dot-enhanced" />
            <div class="pulse-dot-enhanced" />
          </div>
        </div>

        <div class="loader-text">{randomText}...</div>

        <svg class="loader-logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 123.33 135.19">
          <path
            d="M49.31 14.98c-7.3 7.83-12.04 17.26-16.68 26.74-4.61 9.43-8.71 19.07-11.91 29.08-.05.15-.13.28-.2.42l-.01-44.84c0-6.3 5.11-11.41 11.41-11.41l17.39.01zm-8.14 59.89c22.34-.36 44.73 7.67 51.56 42.89H32.34c2.32-14.37 3.49-29.04 8.83-42.89zm38.88-5.93c-9.98-8.26-21.6-10.37-33.94-10.44 3.7-10.03 8.7-19.33 14.79-28.16 8.27 11.9 14.25 24.86 19.15 38.6z"
            fill="currentColor"
          />
          <path
            d="M123.33 26.38v82.81c0 4.72-3.83 8.55-8.55 8.55h-4.49c2.3-5.34 1.13-10.79.25-16.21-1.76-10.85-5.14-21.26-8.8-31.57-3.37-9.5-7.38-18.75-11.86-27.8-4.36-8.81-8.82-17.54-14.95-25.3-.5-.64-1.04-1.26-1.55-1.88h38.55c6.29 0 11.4 5.1 11.4 11.4z"
            fill="currentColor"
          />
        </svg>
      </div>
    </div>
  );
};

/* FormInputView component - for displaying the form input */
const FormInputView = (props: {
  title: string;
  description: string;
  inputParams: any[];
  onSubmit: (formData: object) => void;
  parentBackgroundColor?: string;
  backgroundColor?: string;
  textColor?: string;
  sendButtonColor?: string;
  fontSize?: number;
}) => {
  const [formData, setFormData] = createSignal<Record<string, any>>({});

  const handleInputChange = (name: string, value: any) => {
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    props.onSubmit(formData());
  };

  return (
    <div
      class="w-full h-full flex flex-col items-center justify-center px-4 py-8 rounded-lg"
      style={{
        'font-family': 'Poppins, sans-serif',
        'font-size': props.fontSize ? `${props.fontSize}px` : '16px',
        background: props.parentBackgroundColor || defaultBackgroundColor,
        color: props.textColor || defaultTextColor,
      }}
    >
      <div
        class="w-full max-w-md bg-white shadow-lg rounded-lg overflow-hidden"
        style={{
          'font-family': 'Poppins, sans-serif',
          'font-size': props.fontSize ? `${props.fontSize}px` : '16px',
          background: props.backgroundColor || defaultBackgroundColor,
          color: props.textColor || defaultTextColor,
        }}
      >
        <div class="p-6">
          <h2 class="text-xl font-bold mb-2">{props.title}</h2>
          {props.description && (
            <p class="text-gray-600 mb-6" style={{ color: props.textColor || defaultTextColor }}>
              {props.description}
            </p>
          )}

          <form onSubmit={handleSubmit} class="space-y-4">
            <For each={props.inputParams}>
              {(param) => (
                <div class="space-y-2">
                  <label class="block text-sm font-medium">{param.label}</label>

                  {param.type === 'string' && (
                    <input
                      type="text"
                      class="w-full px-3 py-2 rounded-md focus:outline-none"
                      style={{
                        border: '1px solid #9ca3af',
                        'border-radius': '0.375rem',
                      }}
                      onFocus={(e) => (e.target.style.border = '1px solid #3b82f6')}
                      onBlur={(e) => (e.target.style.border = '1px solid #9ca3af')}
                      name={param.name}
                      onInput={(e) => handleInputChange(param.name, e.target.value)}
                      required
                    />
                  )}

                  {param.type === 'number' && (
                    <input
                      type="number"
                      class="w-full px-3 py-2 rounded-md focus:outline-none"
                      style={{
                        border: '1px solid #9ca3af',
                        'border-radius': '0.375rem',
                      }}
                      onFocus={(e) => (e.target.style.border = '1px solid #3b82f6')}
                      onBlur={(e) => (e.target.style.border = '1px solid #9ca3af')}
                      name={param.name}
                      onInput={(e) => handleInputChange(param.name, parseFloat(e.target.value))}
                      required
                    />
                  )}

                  {param.type === 'boolean' && (
                    <div class="flex items-center">
                      <input
                        type="checkbox"
                        class="h-4 w-4 rounded text-blue-600 focus:ring-blue-500"
                        style={{
                          border: '1px solid #9ca3af',
                        }}
                        name={param.name}
                        onChange={(e) => handleInputChange(param.name, e.target.checked)}
                      />
                      <span class="ml-2">Yes</span>
                    </div>
                  )}

                  {param.type === 'options' && (
                    <select
                      class="w-full px-3 py-2 rounded-md focus:outline-none"
                      style={{
                        border: '1px solid #9ca3af',
                        'border-radius': '0.375rem',
                      }}
                      onFocus={(e) => (e.target.style.border = '1px solid #3b82f6')}
                      onBlur={(e) => (e.target.style.border = '1px solid #9ca3af')}
                      name={param.name}
                      onChange={(e) => handleInputChange(param.name, e.target.value)}
                      required
                    >
                      <option value="">Select an option</option>
                      <For each={param.options}>{(option) => <option value={option.name}>{option.label}</option>}</For>
                    </select>
                  )}
                </div>
              )}
            </For>

            <div class="pt-4">
              <button
                type="submit"
                class="w-full py-2 px-4 text-white font-semibold rounded-md focus:outline-none transition duration-300 ease-in-out"
                style={{
                  'background-color': props.sendButtonColor || '#3B81F6',
                }}
              >
                Submit
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

// Looked up by id at event time, not by a remembered position: cards remove completed tool
// bubbles as they arrive, which shifts every later message's position.
const findToolCallMessageIndex = (messages: MessageType[], toolCallId: string): number =>
  messages.findIndex((m) => m.type === 'toolCallMessage' && m.toolCalls?.some((tc) => tc.toolCallId === toolCallId));

const replaceMessageVariables = (message: string, sessionId: string): string => {
  // {sessionId} is the canonical template placeholder for the conversation identifier.
  // {chatId} kept as a legacy alias resolving to the same value.
  const variables: Record<string, string> = {
    '{sessionId}': sessionId,
    '{chatId}': sessionId,
    '{timestamp}': Date.now().toString(),
    '{currentPage}': window.location.href,
    '{currentPath}': window.location.pathname,
    '{currentDomain}': window.location.hostname,
  };

  let replacedMessage = message;
  for (const [variable, value] of Object.entries(variables)) {
    replacedMessage = replacedMessage.replace(new RegExp(variable.replace(/[{}]/g, '\\$&'), 'g'), value);
  }
  return replacedMessage;
};

export const Bot = (botProps: BotProps & { class?: string }) => {
  // set a default value for showTitle if not set and merge with other props
  const props = mergeProps({ showTitle: true }, botProps);

  const isAGUI = () => props.protocol === 'ag-ui';
  const endpointId = () => props.agentId ?? props.chatflowid;
  const endpointPath = () => props.apiPath ?? '/api/v1/prediction';
  const predictionUrl = () => `${props.apiHost}${endpointPath()}/${endpointId()}`;

  // Stream ownership seam: if the host (e.g. Bubble) already wired the persistent
  // /stream connection, use what it provided. Otherwise (Full, Popup, etc.) own
  // the connection here so HITL cards + notifications work in every mode.
  const stream = props.registerStreamHandler
    ? {
        streamConnected: () => !!props.streamConnected,
        notifications: () => props.notifications?.() ?? [],
        initialUnread: () => props.initialUnread?.() ?? [],
        unreadCount: () => props.unreadCount ?? 0,
        setUnreadCount: (fn: (prev: number) => number) => props.setUnreadCount?.(fn),
        registerStreamHandler: props.registerStreamHandler,
        refreshUnread: () => props.refreshUnread?.() ?? Promise.resolve(),
        pendingBotMessages: () => props.pendingBotMessages?.() ?? [],
        consumePendingBotMessages: () => props.consumePendingBotMessages?.() ?? [],
      }
    : useAgUiStream({
        apiHost: () => props.apiHost,
        agentId: () => props.agentId,
        chatflowid: () => props.chatflowid,
        protocol: () => props.protocol,
        chatflowConfig: () => props.chatflowConfig,
      });

  // Direction follows the host page's language (dir/lang on <html>), detected
  // and tracked live so the host's language switcher updates the widget without
  // a reload. Set explicitly so the widget isn't at the mercy of inherited dir.
  const detectRtl = () => {
    const root = document.documentElement;
    return root.dir === 'rtl' || /^ar/i.test(root.lang);
  };
  const [isRtl, setIsRtl] = createSignal(typeof document !== 'undefined' && detectRtl());

  onMount(() => {
    const observer = new MutationObserver(() => setIsRtl(detectRtl()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['dir', 'lang'] });
    onCleanup(() => observer.disconnect());
  });

  const titleText = () => (isRtl() && props.title_rtl ? props.title_rtl : props.title);

  let chatContainer: HTMLDivElement | undefined;
  let bottomSpacer: HTMLDivElement | undefined;
  let botContainer: HTMLDivElement | undefined;

  const [userInput, setUserInput] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [sourcePopupOpen, setSourcePopupOpen] = createSignal(false);
  const [sourcePopupSrc, setSourcePopupSrc] = createSignal({});
  const [messages, setMessages] = createSignal<MessageType[]>(
    props.showWelcomeMessage ?? true
      ? [
          {
            message: props.welcomeMessage ?? defaultWelcomeMessage,
            type: 'apiMessage',
          },
        ]
      : [],
    { equals: false },
  );

  const [isChatFlowAvailableToStream, setIsChatFlowAvailableToStream] = createSignal(false);

  // The probe behind isChatFlowAvailableToStream fails silently: sendRequest turns a network
  // error or a non-2xx into { error }, and the flag is only assigned when `data` came back.
  // A single failed probe — a gateway restart while the page loads — therefore pins this
  // instance to the legacy transport for the rest of its life. An 'ag-ui' protocol answers
  // the same question authoritatively, so it must not wait on the probe.
  const useStreamingTransport = () => isAGUI() || isChatFlowAvailableToStream();

  const [chatId, setChatId] = createSignal('');
  const [isMessageStopping, setIsMessageStopping] = createSignal(false);
  const [isWaitingForAutoMessage, setIsWaitingForAutoMessage] = createSignal(false);
  const [loaderVisible, setLoaderVisible] = createSignal(true);
  let loaderShowTime = 0;
  const [starterPrompts, setStarterPrompts] = createSignal<string[]>([], { equals: false });
  const [chatFeedbackStatus, setChatFeedbackStatus] = createSignal<boolean>(false);
  const [fullFileUpload, setFullFileUpload] = createSignal<boolean>(false);
  const [uploadsConfig, setUploadsConfig] = createSignal<UploadsConfig>();
  const [leadsConfig, setLeadsConfig] = createSignal<LeadsConfig>();
  const [isLeadSaved, setIsLeadSaved] = createSignal(false);
  const [leadEmail, setLeadEmail] = createSignal('');
  const [disclaimerPopupOpen, setDisclaimerPopupOpen] = createSignal(false);
  // Running task locks keyed by task_id — several can run at once (e.g. maintenance submitted in one turn).
  const [activeTasks, setActiveTasks] = createSignal<Record<string, TaskLockData>>({});
  const [compacting, setCompacting] = createSignal(false);

  const [openFeedbackDialog, setOpenFeedbackDialog] = createSignal(false);
  const [feedback, setFeedback] = createSignal('');
  const [pendingActionData, setPendingActionData] = createSignal(null);
  const [feedbackType, setFeedbackType] = createSignal('');

  // start input type
  const [startInputType, setStartInputType] = createSignal('');
  const [formTitle, setFormTitle] = createSignal('');
  const [formDescription, setFormDescription] = createSignal('');
  const [formInputsData, setFormInputsData] = createSignal({});
  const [formInputParams, setFormInputParams] = createSignal([]);

  // drag & drop file input
  // TODO: fix this type
  const [previews, setPreviews] = createSignal<FilePreview[]>([]);

  // audio recording
  const [elapsedTime, setElapsedTime] = createSignal('00:00');
  const [isRecording, setIsRecording] = createSignal(false);
  const [recordingNotSupported, setRecordingNotSupported] = createSignal(false);
  const [isLoadingRecording, setIsLoadingRecording] = createSignal(false);

  // follow-up prompts
  const [followUpPromptsStatus, setFollowUpPromptsStatus] = createSignal<boolean>(false);
  const [followUpPrompts, setFollowUpPrompts] = createSignal<string[]>([]);

  const [quickActions, setQuickActions] = createSignal<QuickAction[]>([]);
  let quickActionsGeneration = 0;
  let quickActionsEpoch = 0;

  /** Disown every quick-actions request in flight — called on any identity change. */
  const invalidateQuickActions = () => {
    quickActionsEpoch += 1;
    quickActionsGeneration += 1;
  };

  // Identity is not on flat props: userId and userToken live under chatflowConfig.vars,
  // and agentId falls back to chatflowid. Same source the AnnouncementsButton call site
  // in this file uses — the only other consumer of this identity.
  const quickActionUserId = (): string => ((props.chatflowConfig?.vars as any)?.userId as string) ?? '';
  const quickActionUserToken = (): string => ((props.chatflowConfig?.vars as any)?.userToken as string) ?? '';
  const quickActionAgentId = (): string => props.agentId ?? props.chatflowid ?? '';

  const quickActionIdentity = (): QuickActionIdentity => ({
    apiHost: props.apiHost ?? '',
    userId: quickActionUserId(),
    agentId: quickActionAgentId(),
    userToken: quickActionUserToken(),
  });

  const refreshQuickActions = async () => {
    if (!quickActionUserId()) return;
    const mine = ++quickActionsGeneration;
    const myEpoch = quickActionsEpoch;
    try {
      const actions = await fetchQuickActions(quickActionIdentity());
      if (myEpoch !== quickActionsEpoch || mine !== quickActionsGeneration) return;
      setQuickActions(actions);
    } catch (err) {
      // An affordance, not content: a failed fetch renders no row and no error state.
      console.warn('[QuickActions] fetch failed:', err);
    }
  };

  onMount(() => {
    void refreshQuickActions();
  });

  // A session that switches user or agent must not keep showing the previous
  // identity's actions. `defer: true` so this does not double the mount fetch.
  createEffect(
    on(
      () => `${quickActionUserId()}|${quickActionAgentId()}`,
      () => {
        // Invalidate BEFORE clearing, so a reply already on the wire cannot write
        // into the list we are about to hand to the next identity. This runs even
        // when the new user id is empty (logout), which refresh alone cannot cover.
        invalidateQuickActions();
        setQuickActions([]);
        void refreshQuickActions();
      },
      { defer: true },
    ),
  );

  // drag & drop
  const [isDragActive, setIsDragActive] = createSignal(false);
  const [uploadedFiles, setUploadedFiles] = createSignal<{ file: File; type: string }[]>([]);
  const [fullFileUploadAllowedTypes, setFullFileUploadAllowedTypes] = createSignal('*');

  // TTS state
  const [isTTSLoading, setIsTTSLoading] = createSignal<Record<string, boolean>>({});
  const [isTTSPlaying, setIsTTSPlaying] = createSignal<Record<string, boolean>>({});
  const [ttsAudio, setTtsAudio] = createSignal<Record<string, HTMLAudioElement>>({});
  const [isTTSEnabled, setIsTTSEnabled] = createSignal(false);
  const [ttsStreamingState, setTtsStreamingState] = createSignal({
    mediaSource: null as MediaSource | null,
    sourceBuffer: null as SourceBuffer | null,
    audio: null as HTMLAudioElement | null,
    chunkQueue: [] as Uint8Array[],
    isBuffering: false,
    audioFormat: null as string | null,
    abortController: null as AbortController | null,
  });

  // TTS auto-scroll prevention refs
  let isTTSActionRef = false;
  let ttsTimeoutRef: ReturnType<typeof setTimeout> | null = null;

  // Angular Bridge integration - receive events and send to LLM
  useChatbotBridge((event) => {
    // Build prompt from event using configured template
    const prompt = buildPromptFromEvent(event);

    // Send to LLM
    handleSubmit(prompt);
  });

  const [reportEnvironment, setReportEnvironment] = createSignal('');
  const reportScope = () => ({
    apiHost: props.apiHost ?? '',
    userId: String((props.chatflowConfig?.vars as any)?.userId ?? ''),
    userToken: String((props.chatflowConfig?.vars as any)?.userToken ?? ''),
    agentId: props.agentId ?? '',
    sessionId: chatId(),
    environment: reportEnvironment(),
  });
  const reportScopeKey = () => {
    const s = reportScope();
    return [s.apiHost, s.userId, s.agentId, s.sessionId, s.environment].join('|');
  };
  const [reportFollowups, setReportFollowups] = createSignal<ReportFollowup[]>([]);
  const [internalReportQuestions, setInternalReportQuestions] = createSignal<string[]>([]);
  createEffect(
    on(
      reportScopeKey,
      () => {
        setReportFollowups([]);
        setInternalReportQuestions([]);
        setMessages((messages) => messages.filter((message) => !message.reportRunId && !isPipelineCard(message)));
      },
      { defer: true },
    ),
  );
  const queueReportFollowup = (event: ReportFollowup) => {
    const s = reportScope();
    if (!reports.enabled() || event.session_id !== s.sessionId || event.environment !== s.environment) return;
    setReportFollowups((previous) => {
      const existing = previous.findIndex((item) => item.message_id === event.message_id);
      if (existing < 0) return [...previous, event];
      if (JSON.stringify(previous[existing]) === JSON.stringify(event)) return previous;
      return previous.map((item, index) => (index === existing ? event : item));
    });
  };
  const reports = useReports(reportScope, () => props.chatOpened?.() ?? true, queueReportFollowup, setInternalReportQuestions, {
    pendingRunIds: () =>
      messages()
        .filter((message) => isPipelineCard(message) && ['admitted', 'running'].includes(message.card?.data.status))
        .map((message) => message.card!.data.run_id)
        .filter(Boolean),
    update: (runs) => {
      const byId = new Map(runs.map((run) => [run.run_id, run]));
      setMessages((previous) =>
        previous.map((message) => {
          if (!isPipelineCard(message)) return message;
          const card = message.card!;
          const run = byId.get(card.data.run_id);
          if (!run) return message;
          return {
            ...message,
            card: {
              ...card,
              data: {
                ...card.data,
                status: run.availability === 'expired' ? 'expired' : run.status,
                row_count: run.result_summary?.row_count,
                expected_count: run.result_summary?.expected_count,
                complete: run.result_summary?.complete,
                column_count: run.result_summary?.column_count,
                expires_at: run.expires_at,
              },
            },
          };
        }),
      );
    },
  });

  createEffect(() => {
    if (!reports.enabled()) {
      setReportFollowups([]);
      setInternalReportQuestions([]);
      setMessages((previous) => previous.filter((message) => !message.reportRunId && !isPipelineCard(message)));
    }
  });

  // Persistent SSE connection for proactive event delivery
  const handleStreamEvent = (event: StreamEvent) => {
    const task = event.task_id ? activeTasks()[event.task_id] : undefined;
    if (task) {
      const steps = (task.context?.steps ?? []) as Array<{ step_id: string; label: string; triggers: string[] }>;
      const isFinal = task.final_statuses?.includes(event.status);

      if (steps.length > 0) {
        const patches: Array<{ op: string; path: string; value: any }> = [];
        let matched = false;
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];
          if (step.triggers?.includes(event.status)) {
            matched = true;
            patches.push({
              op: 'replace',
              path: `/steps/${i}/status`,
              value: isFinal && ['failed', 'escalated'].includes(event.status) ? 'failed' : 'completed',
            });
            if (event.message) {
              const msg = String(event.message);
              const field = /critical|error/i.test(msg) ? 'error' : 'result';
              patches.push({ op: 'replace', path: `/steps/${i}/${field}`, value: msg });
            }
            if (event.details && typeof event.details === 'object') {
              patches.push({ op: 'replace', path: `/steps/${i}/details`, value: event.details });
            }
          } else if (!matched) {
            patches.push({ op: 'replace', path: `/steps/${i}/status`, value: 'completed' });
          } else {
            break;
          }
        }
        if (patches.length > 0) updateProgressCard(task.task_id, patches);
      }

      if (isFinal) {
        setActiveTasks((prev) => {
          const { [task.task_id]: _finished, ...running } = prev;
          return running;
        });
      }
      return;
    }

    switch (event.type) {
      case 'ack':
        setReportEnvironment(typeof event.environment === 'string' ? event.environment : '');
        queueMicrotask(() => reports.event(event));
        break;
      case 'pipeline_changed':
      case 'pipeline_report_changed':
        reports.event(event);
        break;
      case 'bot_message':
        if (event.run_id) {
          reports.event(event);
          queueReportFollowup(event as ReportFollowup);
          break;
        }
        setMessages((prev) => [...prev, { message: event.text ?? '', type: 'apiMessage' }]);
        break;
      case 'notification': {
        // Only reached when the panel is visible — useAgUiStream filters hidden
        // events before fan-out. Render as live bubble + mark read.
        const notif = event as unknown as Notification;
        setMessages((prev) => [
          ...prev,
          {
            message: '',
            type: 'notification',
            notification: notif,
          } as any,
        ]);
        const apiHost = props.apiHost ?? '';
        const vars = (props.chatflowConfig?.vars ?? {}) as Record<string, string>;
        markNotificationsRead({ apiHost, userId: vars.userId ?? '', userToken: vars.userToken ?? '', agentId: props.agentId ?? '' }, [
          notif.notification_id,
        ]).catch(/* no-op */ Function.prototype as () => void);
        break;
      }
      case 'bulk_card':
        upsertBulkCard(event.card as CardData);
        break;
      case 'confirm_card': {
        // The server re-sends open cards when the stream reconnects; a card already shown stays single.
        if (messages().some((m) => m.card?.card_id === event.wait_id)) break;
        const rawActions = (event.actions ?? []) as Array<Record<string, any>>;
        const confirmCard: CardData = {
          card_id: event.wait_id,
          type_id: 'confirm',
          data: {
            title: event.title,
            message: event.message,
            danger: event.danger,
            wait_id: event.wait_id,
            expires_at: localExpiresAt(event.expires_in_s, event.expires_at, Date.now()),
          },
          actions: rawActions.map((a) => ({
            action_id: a.action_id ?? a.id,
            label: a.label,
            style: (a.action_id ?? a.id) === 'approve' ? 'primary' : 'secondary',
            payload_fields: a.payload_fields ?? [],
          })),
        };
        addCardMessage(confirmCard);
        break;
      }
      default:
        console.log('[STREAM] Event:', event);
    }
  };

  createEffect(() => {
    const unregister = untrack(() => stream.registerStreamHandler(handleStreamEvent));
    // Refresh the unread snapshot each time Bot mounts — notifications that
    // arrived while the chat panel was closed were captured in useAgUiStream's
    // live signal but never rendered (handleStreamEvent wasn't registered).
    // Path A reads stream.initialUnread(), so we need that signal re-hydrated
    // from the server here for the summary card to reflect "what you missed".
    void stream.refreshUnread();
    onCleanup(unregister);
  });

  createMemo(() => {
    const vars = (props.chatflowConfig?.vars as any) ?? {};
    setChatId(getOrCreateSessionId(props.chatflowid, vars.customerId?.toString(), vars.userId));
  });

  onMount(() => {
    if (botProps?.observersConfig) {
      const { observeUserInput, observeLoading, observeMessages } = botProps.observersConfig;
      typeof observeUserInput === 'function' &&
        // eslint-disable-next-line solid/reactivity
        createMemo(() => {
          observeUserInput(userInput());
        });
      typeof observeLoading === 'function' &&
        // eslint-disable-next-line solid/reactivity
        createMemo(() => {
          observeLoading(loading());
        });
      typeof observeMessages === 'function' &&
        // eslint-disable-next-line solid/reactivity
        createMemo(() => {
          observeMessages(messages());
        });
    }
  });

  // Notification injection (Path A — "while you were away"). Runs whenever
  // initialUnread changes (SSE connect + every panel re-open via refreshUnread).
  // Tracks per-notification_id to avoid duplicating items already rendered in
  // a prior summary — so re-opens only show items that arrived while closed.
  const [historyLoaded, setHistoryLoaded] = createSignal(false);
  createEffect(() => {
    if (!historyLoaded() || loading()) return;
    const incoming = reportFollowups();
    const internal = internalReportQuestions();
    const scope = reportScopeKey();
    if (!incoming.length && !internal.length) return;
    setMessages((previous) => {
      let merged = previous.filter(
        (message) =>
          !(message.type === 'userMessage' && internal.includes(message.message)) && (!message.reportScope || message.reportScope === scope),
      );
      for (const event of incoming) {
        const matches = (message: MessageType) =>
          message.reportMessageId === event.message_id ||
          message.messageId === event.message_id ||
          (!!event.flowise_message_id && (message.messageId === event.flowise_message_id || message.id === event.flowise_message_id));
        const existingIndex = merged.findIndex(matches);
        const existing = merged[existingIndex];
        merged = merged.filter((message) => !matches(message));
        const entry: MessageType = {
          ...existing,
          type: 'apiMessage',
          message: event.text,
          messageId: event.flowise_message_id || event.message_id,
          reportMessageId: event.message_id,
          reportRunId: event.run_id,
          reportScope: scope,
        };
        if (existing) {
          merged.splice(Math.min(existingIndex, merged.length), 0, entry);
        } else merged.push(entry);
      }
      return merged;
    });
  });
  const renderedNotificationIds = new Set<string>();
  createEffect(() => {
    if (!historyLoaded()) return;
    const notifs = stream.initialUnread();
    const newNotifs = notifs.filter((n) => !renderedNotificationIds.has(n.notification_id));
    if (newNotifs.length === 0) return;

    newNotifs.forEach((n) => renderedNotificationIds.add(n.notification_id));

    setMessages((prev) => [...prev, { message: '', type: 'notificationSummary', notifications: newNotifs } as any]);
    const apiHost = props.apiHost ?? '';
    const vars = (props.chatflowConfig?.vars ?? {}) as Record<string, string>;
    const ids = newNotifs.map((n) => n.notification_id);
    markNotificationsRead({ apiHost, userId: vars.userId ?? '', userToken: vars.userToken ?? '', agentId: props.agentId ?? '' }, ids).catch(
      /* no-op */ Function.prototype as () => void,
    );
    stream.setUnreadCount(() => 0);

    setTimeout(() => {
      chatContainer?.scrollTo(0, chatContainer.scrollHeight);
    }, 50);
  });

  // Drain bot_message events that arrived while the panel was closed.
  // useAgUiStream buffers them; appending here mirrors the live handler in
  // handleStreamEvent (case 'bot_message').
  createEffect(() => {
    if (!historyLoaded()) return;
    const pending = stream.pendingBotMessages();
    if (pending.length === 0) return;
    const drained = stream.consumePendingBotMessages();
    if (drained.length === 0) return;
    drained.filter((event) => event.run_id).forEach((event) => queueReportFollowup(event as ReportFollowup));
    setMessages((prev) => [
      ...prev,
      ...drained.filter((event) => !event.run_id).map((event) => ({ message: event.text ?? '', type: 'apiMessage' }) as MessageType),
    ]);
    setTimeout(() => {
      chatContainer?.scrollTo(0, chatContainer.scrollHeight);
    }, 50);
  });

  const scrollToBottom = () => {
    setTimeout(() => {
      chatContainer?.scrollTo(0, chatContainer.scrollHeight);
    }, 50);
  };

  // Helper function to manage TTS action flag
  const setTTSAction = (isActive: boolean) => {
    isTTSActionRef = isActive;
    if (ttsTimeoutRef) {
      clearTimeout(ttsTimeoutRef);
      ttsTimeoutRef = null;
    }
    if (isActive) {
      // Reset the flag after a longer delay to ensure all state changes are complete
      ttsTimeoutRef = setTimeout(() => {
        isTTSActionRef = false;
        ttsTimeoutRef = null;
      }, 300);
    }
  };

  /**
   * Add each chat message into localStorage
   */
  const addChatMessage = (allMessage: MessageType[]) => {
    const messages = allMessage
      .filter((item) => !isPipelineCard(item))
      .map((item) => {
        if (item.fileUploads) {
          const fileUploads = item?.fileUploads.map((file) => ({
            type: file.type,
            name: file.name,
            mime: file.mime,
          }));
          return { ...item, fileUploads };
        }
        return item;
      });
    setLocalStorageChatflow(props.chatflowid, chatId(), { chatHistory: messages });
  };

  // Define the audioRef
  let audioRef: HTMLAudioElement | undefined;
  // CDN link for default receive sound
  const defaultReceiveSound = 'https://cdn.jsdelivr.net/gh/FlowiseAI/FlowiseChatEmbed@latest/src/assets/receive_message.mp3';
  const playReceiveSound = () => {
    if (props.textInput?.receiveMessageSound) {
      let audioSrc = defaultReceiveSound;
      if (props.textInput?.receiveSoundLocation) {
        audioSrc = props.textInput?.receiveSoundLocation;
      }
      audioRef = new Audio(audioSrc);
      audioRef.play();
    }
  };

  let hasSoundPlayed = false;

  const extractAndDispatchCommands = () => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      const lastMsg = allMessages[allMessages.length - 1];

      if (lastMsg && lastMsg.type === 'apiMessage') {
        const { displayText, commands } = extractCommands(lastMsg.message);
        lastMsg.message = displayText;

        commands.forEach((command) => {
          console.log('[Bridge] Sending command to Angular:', command);
          window.dispatchEvent(new CustomEvent('chatbot:command', { detail: command }));
        });

        addChatMessage(allMessages);
      }
      return allMessages;
    });
  };

  // A turn that shows a chart shows its text reply inside the chart card as the caption, not as a second bubble.
  // The reply's message can sit before OR after the card (the assistant message is created when the turn starts, the
  // card arrives later), so the search covers the whole turn: from the user message before to the next user message.
  const turnBounds = (messageIndex: number): [number, number] => {
    const all = messages();
    let start = messageIndex;
    while (start > 0 && all[start - 1].type !== 'userMessage') start--;
    let end = messageIndex;
    while (end < all.length - 1 && all[end + 1].type !== 'userMessage') end++;
    return [start, end];
  };

  /** Index of the chart card and of the reply that becomes its caption in the turn containing `messageIndex` (-1 when none). */
  const chartTurn = (messageIndex: number): { card: number; reply: number } => {
    const all = messages();
    const [start, end] = turnBounds(messageIndex);
    let card = -1;
    let reply = -1;
    for (let i = start; i <= end; i++) {
      const m = all[i];
      if (m.type === 'cardMessage' && m.card?.type_id === 'chart') card = i;
      if (m.type === 'apiMessage' && m.message.trim() !== '') reply = i;
    }
    return card >= 0 ? { card, reply } : { card: -1, reply: -1 };
  };

  /** Caption text for the chart card at `cardIndex` ('' for any card but the turn's last one, or before the reply has text). */
  const chartCaption = (cardIndex: number): string => {
    const turn = chartTurn(cardIndex);
    return turn.card === cardIndex && turn.reply >= 0 ? messages()[turn.reply].message.trim() : '';
  };

  /** True for the reply that is drawn inside a chart card, so its own text bubble must not be shown. */
  const isChartCaption = (messageIndex: number): boolean => chartTurn(messageIndex).reply === messageIndex;

  const updateLastMessage = (text: string) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
      if (!text) return allMessages;

      allMessages[allMessages.length - 1].message += text;
      allMessages[allMessages.length - 1].rating = undefined;
      allMessages[allMessages.length - 1].dateTime = new Date().toISOString();

      if (!hasSoundPlayed) {
        playReceiveSound();
        hasSoundPlayed = true;
      }
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const addCardMessage = (card: CardData) => {
    if (card.data?.entity_type === 'pipeline_result') {
      const data = card.data;
      card = {
        ...card,
        data: {
          entity_type: 'pipeline_result',
          run_id: data.run_id,
          submission_ref: data.submission_ref,
          title: data.title,
          status: data.status,
          row_count: data.row_count,
          expected_count: data.expected_count,
          complete: data.complete,
          expires_at: data.expires_at,
          column_count: data.column_count ?? data.columns?.length,
        },
      };
    }
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      const cardMsg = { message: '', type: 'cardMessage' as messageType, card, dateTime: new Date().toISOString() };

      // Remove the just-completed tool call bubble when an entity/progress card arrives —
      // the card CONTAINS the tool result, so the transient bubble is redundant.
      // Walk from the end so we drop only the most-recent completed call, not earlier ones.
      // For confirm cards, KEEP the tool call bubble: it serves as the persistent
      // history marker that transitions from spinner → completed/cancelled,
      // matching the Claude Code "tool call: <name>" pattern.
      if (card.type_id === 'entity' || card.type_id === 'progress') {
        for (let i = allMessages.length - 1; i >= 0; i--) {
          const m = allMessages[i];
          if (m.type === 'toolCallMessage' && m.toolCalls?.[0]?.status === 'completed') {
            allMessages.splice(i, 1);
            break;
          }
        }
      }

      // Insert card before the current streaming apiMessage so the empty
      // apiMessage stays last and LoadingBubble can render on it.
      const lastIdx = allMessages.length - 1;
      if (lastIdx >= 0 && allMessages[lastIdx].type === 'apiMessage') {
        allMessages.splice(lastIdx, 0, cardMsg);
      } else {
        allMessages.push(cardMsg);
      }

      addChatMessage(allMessages);
      return allMessages;
    });
    // Admission events can reach the widget before the tool's card is rendered.
    if (card.data?.entity_type === 'pipeline_result' && card.data.run_id) void reports.refresh();
  };

  // Bulk cards republish with a fresh card_id on every update — match on the
  // stable bulk_run_id and replace in place (progress → progress → summary).
  const upsertBulkCard = (card: CardData) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      const runId = card.data?.bulk_run_id;
      for (let i = allMessages.length - 1; i >= 0; i--) {
        const m = allMessages[i];
        if (
          m.type === 'cardMessage' &&
          (m.card?.type_id === 'bulk_progress' || m.card?.type_id === 'bulk_summary') &&
          m.card?.data?.bulk_run_id === runId
        ) {
          allMessages[i] = { ...m, card };
          addChatMessage(allMessages);
          return allMessages;
        }
      }
      allMessages.push({ message: '', type: 'cardMessage' as messageType, card, dateTime: new Date().toISOString() });
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateProgressCard = (cardId: string, delta: Array<{ op: string; path: string; value: any }>) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      for (const msg of allMessages) {
        if (msg.card?.card_id === cardId && msg.card?.type_id === 'progress') {
          for (const patch of delta) {
            if (patch.op === 'replace' && patch.path) {
              const match = patch.path.match(/^\/steps\/(\d+)\/(.+)$/);
              if (match) {
                const idx = parseInt(match[1], 10);
                const field = match[2];
                const steps = msg.card.data.steps as any[];
                if (steps && steps[idx]) {
                  steps[idx][field] = patch.value;
                }
              }
            }
          }
          break;
        }
      }
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateErrorMessage = (errorMessage: string) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      allMessages.push({ message: props.errorMessage || errorMessage, type: 'apiMessage' });
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateLastMessageSourceDocuments = (sourceDocuments: any) => {
    setMessages((data) => {
      const updated = data.map((item, i) => {
        if (i === data.length - 1) {
          return { ...item, sourceDocuments };
        }
        return item;
      });
      addChatMessage(updated);
      return [...updated];
    });
  };

  const updateLastMessageUsedTools = (usedTools: any[]) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
      allMessages[allMessages.length - 1].usedTools = usedTools;
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateLastMessageFileAnnotations = (fileAnnotations: any) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
      allMessages[allMessages.length - 1].fileAnnotations = fileAnnotations;
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateLastMessageAgentReasoning = (agentReasoning: string | IAgentReasoning[]) => {
    setMessages((data) => {
      const updated = data.map((item, i) => {
        if (i === data.length - 1) {
          return { ...item, agentReasoning: typeof agentReasoning === 'string' ? JSON.parse(agentReasoning) : agentReasoning };
        }
        return item;
      });
      addChatMessage(updated);
      return [...updated];
    });
  };

  const updateAgentFlowEvent = (event: string) => {
    if (event === 'INPROGRESS') {
      setMessages((prevMessages) => [...prevMessages, { message: '', type: 'apiMessage', agentFlowEventStatus: event }]);
    } else {
      setMessages((prevMessages) => {
        const allMessages = [...cloneDeep(prevMessages)];
        if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
        allMessages[allMessages.length - 1].agentFlowEventStatus = event;
        return allMessages;
      });
    }
  };

  const updateAgentFlowExecutedData = (agentFlowExecutedData: any) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
      allMessages[allMessages.length - 1].agentFlowExecutedData = agentFlowExecutedData;
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateLastMessageArtifacts = (artifacts: FileUpload[]) => {
    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
      allMessages[allMessages.length - 1].artifacts = artifacts;
      addChatMessage(allMessages);
      return allMessages;
    });
  };

  const updateLastMessageAction = (action: IAction) => {
    setMessages((data) => {
      const updated = data.map((item, i) => {
        if (i === data.length - 1) {
          return { ...item, action: typeof action === 'string' ? JSON.parse(action) : action };
        }
        return item;
      });
      addChatMessage(updated);
      return [...updated];
    });
  };

  const clearPreviews = () => {
    // Revoke the data uris to avoid memory leaks
    previews().forEach((file) => URL.revokeObjectURL(file.preview));
    setPreviews([]);
  };

  // Handle errors
  const handleError = (message = 'Oops! There seems to be an error. Please try again.', preventOverride?: boolean, restartConversation = false) => {
    let errMessage = message;
    if (!preventOverride && props.errorMessage) {
      errMessage = props.errorMessage;
    }
    setMessages((prevMessages) => {
      const messages: MessageType[] = [...prevMessages, { message: errMessage, type: 'apiMessage', restartConversation }];
      addChatMessage(messages);
      return messages;
    });
    setLoading(false);
    setUserInput('');
    setUploadedFiles([]);
    scrollToBottom();
  };

  const handleDisclaimerAccept = () => {
    setDisclaimerPopupOpen(false); // Close the disclaimer popup
    setCookie('chatbotDisclaimer', 'true', 365); // Disclaimer accepted
  };

  const promptClick = (prompt: string) => {
    handleSubmit(prompt);
  };

  const followUpPromptClick = (prompt: string) => {
    setFollowUpPrompts([]);
    handleSubmit(prompt);
  };

  const updateMetadata = (data: any, input: string) => {
    if (data.chatId) {
      setChatId(data.chatId);
    }

    // set message id that is needed for feedback
    if (data.chatMessageId) {
      setMessages((prevMessages) => {
        const allMessages = [...cloneDeep(prevMessages)];
        if (allMessages[allMessages.length - 1].type === 'apiMessage') {
          allMessages[allMessages.length - 1].messageId = data.chatMessageId;
        }
        addChatMessage(allMessages);
        return allMessages;
      });
    }

    if (input === '' && data.question) {
      // the response contains the question even if it was in an audio format
      // so if input is empty but the response contains the question, update the user message to show the question
      setMessages((prevMessages) => {
        const allMessages = [...cloneDeep(prevMessages)];
        if (allMessages[allMessages.length - 2].type === 'apiMessage') return allMessages;
        allMessages[allMessages.length - 2].message = data.question;
        addChatMessage(allMessages);
        return allMessages;
      });
    }

    if (data.followUpPrompts) {
      setMessages((prevMessages) => {
        const allMessages = [...cloneDeep(prevMessages)];
        if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
        allMessages[allMessages.length - 1].followUpPrompts = data.followUpPrompts;
        addChatMessage(allMessages);
        return allMessages;
      });
      setFollowUpPrompts(JSON.parse(data.followUpPrompts));
    }
  };

  const fetchResponseFromEventStream = async (chatflowid: string, params: any) => {
    const chatId = params.chatId;
    const input = params.question;
    params.streaming = true;
    fetchEventSource(predictionUrl(), {
      openWhenHidden: true,
      method: 'POST',
      body: JSON.stringify(params),
      headers: {
        'Content-Type': 'application/json',
      },
      async onopen(response) {
        if (response.ok && response.headers.get('content-type')?.startsWith(EventStreamContentType)) {
          return; // everything's good
        } else if (response.status === 429) {
          const errMessage = (await response.text()) ?? 'Too many requests. Please try again later.';
          handleError(errMessage, true);
          throw new Error(errMessage);
        } else if (response.status === 403) {
          const errMessage = (await response.text()) ?? 'Unauthorized';
          handleError(errMessage);
          throw new Error(errMessage);
        } else if (response.status === 401) {
          const errMessage = (await response.text()) ?? 'Unauthenticated';
          handleError(errMessage);
          throw new Error(errMessage);
        } else {
          throw new Error();
        }
      },
      async onmessage(ev) {
        const payload = JSON.parse(ev.data);
        switch (payload.event) {
          case 'start':
            setMessages((prevMessages) => [...prevMessages, { message: '', type: 'apiMessage' }]);
            break;
          case 'token':
            updateLastMessage(payload.data);
            break;
          case 'sourceDocuments':
            updateLastMessageSourceDocuments(payload.data);
            break;
          case 'usedTools':
            updateLastMessageUsedTools(payload.data);
            break;
          case 'fileAnnotations':
            updateLastMessageFileAnnotations(payload.data);
            break;
          case 'agentReasoning':
            updateLastMessageAgentReasoning(payload.data);
            break;
          case 'agentFlowEvent':
            updateAgentFlowEvent(payload.data);
            break;
          case 'agentFlowExecutedData':
            updateAgentFlowExecutedData(payload.data);
            break;
          case 'action':
            updateLastMessageAction(payload.data);
            break;
          case 'artifacts':
            updateLastMessageArtifacts(payload.data);
            break;
          case 'metadata':
            updateMetadata(payload.data, input);
            break;
          case 'error':
            updateErrorMessage(payload.data);
            break;
          case 'abort':
            abortMessage();
            closeResponse();
            break;
          case 'end':
            extractAndDispatchCommands();
            setLocalStorageChatflow(chatflowid, chatId);
            closeResponse();
            break;
          case 'tts_start':
            handleTTSStart(payload.data);
            break;
          case 'tts_data':
            handleTTSDataChunk(payload.data.audioChunk);
            break;
          case 'tts_end':
            handleTTSEnd();
            break;
          case 'tts_abort':
            handleTTSAbort(payload.data);
            break;
        }
      },
      async onclose() {
        closeResponse();
      },
      onerror(err) {
        console.error('EventSource Error: ', err);
        closeResponse();
        throw err;
      },
    });
  };

  const fetchResponseFromAGUIStream = async (chatflowid: string, params: any) => {
    const chatIdVal = params.chatId;

    let lastProgressCardId: string | null = null;
    let compactedThisTurn = false;
    let recoverableDraft: string | undefined;
    const reportsTurn = reports.enabled();

    const aguiHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Protocol': 'ag-ui',
    };
    if (props.agentId) aguiHeaders['X-Agent-ID'] = props.agentId;
    const vars = (props.chatflowConfig?.vars ?? {}) as Record<string, string>;
    if (vars.userId) aguiHeaders['X-User-ID'] = vars.userId;
    if (vars.userToken) aguiHeaders['X-User-Token'] = vars.userToken;
    aguiHeaders['X-Session-ID'] = chatIdVal;

    fetchEventSource(predictionUrl(), {
      openWhenHidden: true,
      method: 'POST',
      body: JSON.stringify(params),
      headers: aguiHeaders,
      async onopen(response) {
        if (response.ok) return;
        const errMessage = (await response.text()) ?? 'Request failed';
        if (!reportsTurn) {
          handleError(errMessage, response.status === 429);
          throw new Error(errMessage);
        }
        let failure: { error?: string; detail?: string; preserve_draft?: boolean } = {};
        try {
          failure = JSON.parse(errMessage);
        } catch {
          /* Non-JSON refusal. */
        }
        if (failure.preserve_draft === true || response.status === 409 || response.status === 503) {
          recoverableDraft = typeof params.question === 'string' ? params.question : userInput();
        }
        const uncertain = response.status === 503 && failure.error === 'conversation_uncertain';
        const detail = typeof failure.detail === 'string' ? failure.detail : undefined;
        const fallback =
          recoverableDraft !== undefined
            ? 'Chat is busy or temporarily unavailable. Your draft is preserved; please try again.'
            : 'Unable to send your message. Please try again.';
        handleError(
          uncertain
            ? 'The previous reply’s outcome is unconfirmed. Start a new chat or contact support. Your draft is preserved.'
            : detail ?? fallback,
          true,
          uncertain,
        );
        if (response.status === 401 || response.status === 403) reports.event({ type: 'ack', pipeline_reports: false, authorization_error: true });
        throw new Error(errMessage);
      },
      onmessage(ev) {
        const action = parseAGUIEvent(ev.data);
        if (!action) return;

        switch (action.type) {
          case 'run_started':
            break;

          case 'text_start':
            if (compactedThisTurn) {
              setMessages((prev) => [...prev, { message: '', type: 'compactionDivider' }]);
              compactedThisTurn = false;
            }
            setMessages((prev) => [...prev, { message: '', type: 'apiMessage' }]);
            break;

          case 'text_delta':
            updateLastMessage(action.delta);
            break;

          case 'text_end':
            break;

          case 'card':
            addCardMessage(action.card);
            if (action.card.data?.run_id) void reports.refresh();
            if (action.card.type_id === 'progress') {
              lastProgressCardId = action.card.card_id;
            }
            break;

          case 'task_lock':
            setActiveTasks((prev) => ({ ...prev, [action.lock.task_id]: action.lock }));
            break;

          case 'state_delta':
            if (lastProgressCardId) {
              updateProgressCard(lastProgressCardId, action.delta);
            }
            break;

          case 'tool_call_start': {
            const tcData: ToolCallData = { toolCallId: action.toolCallId, toolName: action.toolName, args: '', status: 'calling' };
            setMessages((prev) => {
              const all = [...cloneDeep(prev)];
              all.push({ message: '', type: 'toolCallMessage' as messageType, toolCalls: [tcData] });
              return all;
            });
            break;
          }

          case 'tool_call_args': {
            setMessages((prev) => {
              const all = [...cloneDeep(prev)];
              const msgIdx = findToolCallMessageIndex(all, action.toolCallId);
              if (msgIdx === -1) return all;
              all[msgIdx] = {
                ...all[msgIdx],
                toolCalls: all[msgIdx].toolCalls!.map((tc) => (tc.toolCallId === action.toolCallId ? { ...tc, args: tc.args + action.delta } : tc)),
              };
              return all;
            });
            break;
          }

          case 'tool_call_end': {
            setMessages((prev) => {
              const all = [...cloneDeep(prev)];
              const msgIdx = findToolCallMessageIndex(all, action.toolCallId);
              if (msgIdx === -1) return all;
              all[msgIdx] = {
                ...all[msgIdx],
                // Don't overwrite a 'cancelled' status — that was set by the user
                // clicking Cancel on a HITL card and must persist as history.
                toolCalls: all[msgIdx].toolCalls!.map((tc) =>
                  tc.toolCallId === action.toolCallId && tc.status !== 'cancelled' ? { ...tc, status: 'completed' as const } : tc,
                ),
              };
              return all;
            });
            break;
          }

          case 'activity':
            break;

          case 'compaction':
            if (action.phase === 'start') {
              setCompacting(true);
            } else {
              setCompacting(false);
              if (action.ok) compactedThisTurn = true;
            }
            break;

          case 'run_finished':
            setLocalStorageChatflow(chatflowid, chatIdVal);
            closeResponse();
            break;

          case 'run_error':
            handleError(action.message);
            closeResponse();
            break;
        }
      },
      onclose() {
        closeResponse();
      },
      onerror(err) {
        console.error('AG-UI EventSource Error:', err);
        closeResponse();
        if (recoverableDraft !== undefined) setUserInput(recoverableDraft);
        throw err;
      },
    }).catch(() => undefined);
  };

  const hideAutoMessageLoader = () => {
    const MIN_DISPLAY_TIME = 500;
    const elapsed = Date.now() - loaderShowTime;
    const remainingTime = Math.max(0, MIN_DISPLAY_TIME - elapsed);

    setTimeout(() => {
      setLoaderVisible(false);
      setTimeout(() => {
        setIsWaitingForAutoMessage(false);
      }, 400);
    }, remainingTime);
  };

  const closeResponse = () => {
    if (isWaitingForAutoMessage()) {
      hideAutoMessageLoader();
    }
    // Reconcile any tool call still 'calling' once the response closes: the stream
    // ended without its TOOL_CALL_END (e.g. the tool errored), so the spinner would
    // otherwise spin forever. Mark it 'failed' — never overwrite a user 'cancelled'.
    setMessages((prev) =>
      prev.map((m) =>
        m.type === 'toolCallMessage' && m.toolCalls?.some((tc) => tc.status === 'calling')
          ? { ...m, toolCalls: m.toolCalls.map((tc) => (tc.status === 'calling' ? { ...tc, status: 'failed' as const } : tc)) }
          : m,
      ),
    );
    setLoading(false);
    setUserInput('');
    setUploadedFiles([]);
    hasSoundPlayed = false;
    setTimeout(() => {
      scrollToBottom();
    }, 100);
  };

  const abortMessage = () => {
    setIsMessageStopping(false);

    // Stop all TTS when aborting message
    stopAllTTS();

    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      if (allMessages[allMessages.length - 1].type === 'userMessage') return allMessages;
      const lastAgentReasoning = allMessages[allMessages.length - 1].agentReasoning;
      if (lastAgentReasoning && lastAgentReasoning.length > 0) {
        allMessages[allMessages.length - 1].agentReasoning = lastAgentReasoning.filter((reasoning) => !reasoning.nextAgent);
      }
      return allMessages;
    });
  };

  const handleFileUploads = async (uploads: IUploads) => {
    if (!uploadedFiles().length) return uploads;

    if (fullFileUpload()) {
      const filesWithFullUploadType = uploadedFiles().filter((file) => file.type === 'file:full');

      if (filesWithFullUploadType.length > 0) {
        const formData = new FormData();
        for (const file of filesWithFullUploadType) {
          formData.append('files', file.file);
        }
        formData.append('chatId', chatId());

        const response = await createAttachmentWithFormData({
          chatflowid: props.chatflowid,
          apiHost: props.apiHost,
          formData: formData,
        });

        if (!response.data) {
          throw new Error('Unable to upload documents');
        } else {
          const data = response.data as any;
          for (const extractedFileData of data) {
            const content = extractedFileData.content;
            const fileName = extractedFileData.name;

            // find matching name in previews and replace data with content
            const uploadIndex = uploads.findIndex((upload) => upload.name === fileName);
            if (uploadIndex !== -1) {
              uploads[uploadIndex] = {
                ...uploads[uploadIndex],
                data: content,
                name: fileName,
                type: 'file:full',
              };
            }
          }
        }
      }
    } else if (uploadsConfig()?.isRAGFileUploadAllowed) {
      const filesWithRAGUploadType = uploadedFiles().filter((file) => file.type === 'file:rag');

      if (filesWithRAGUploadType.length > 0) {
        const formData = new FormData();
        for (const file of filesWithRAGUploadType) {
          formData.append('files', file.file);
        }
        formData.append('chatId', chatId());

        const response = await upsertVectorStoreWithFormData({
          chatflowid: props.chatflowid,
          apiHost: props.apiHost,
          formData: formData,
        });

        if (!response.data) {
          throw new Error('Unable to upload documents');
        } else {
          // delay for vector store to be updated
          const delay = (delayInms: number) => {
            return new Promise((resolve) => setTimeout(resolve, delayInms));
          };
          await delay(2500); //TODO: check if embeddings can be retrieved using file name as metadata filter

          uploads = uploads.map((upload) => {
            return {
              ...upload,
              type: 'file:rag',
            };
          });
        }
      }
    }
    return uploads;
  };

  /** Apply the server's reply to a card answer (kept on card.data so it survives remounts). */
  const applyResolveOutcome = (cardId: string, outcome: 'keep' | 'expired' | 'reopen') => {
    if (outcome === 'keep') return;
    setMessages((prev) => {
      const updated = [...cloneDeep(prev)];
      const target = updated.find((msg) => msg.card?.card_id === cardId);
      if (!target?.card) return prev;
      if (outcome === 'expired') (target.card.data as any).submitted_action = 'expired';
      else delete (target.card.data as any).submitted_action;
      addChatMessage(updated);
      return updated;
    });
  };

  const sendCardInteraction = async (interaction: CardInteraction) => {
    const isHitlResolve = !!interaction.wait_id;

    if (!isHitlResolve) {
      setLoading(true);
      scrollToBottom();
    }

    const body: any = {
      question: '',
      chatId: chatId(),
      card_interaction: {
        card_id: interaction.card_id,
        action_id: interaction.action_id,
        payload: interaction.payload,
        ...(interaction.wait_id && { wait_id: interaction.wait_id }),
      },
    };

    if (isHitlResolve) {
      // Bypass the AG-UI stream parser for HITL resolves.
      // The server short-circuits with a plain JSON 200 (not an SSE stream),
      // and the LLM response is delivered via the ORIGINAL /chat request that
      // is still pending. Touching loading state here would clobber the
      // original request's loading flag, causing the LoadingBubble to vanish
      // during the post-approve wait.
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (props.agentId) headers['X-Agent-ID'] = props.agentId;
      const vars = (props.chatflowConfig?.vars ?? {}) as Record<string, string>;
      if (vars.userId) headers['X-User-ID'] = vars.userId;
      if (vars.userToken) headers['X-User-Token'] = vars.userToken;
      try {
        const response = await fetch(predictionUrl(), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        applyResolveOutcome(interaction.card_id, resolveOutcomeAction(response.status));
      } catch (err) {
        console.error('HITL card resolve failed', err);
        applyResolveOutcome(interaction.card_id, resolveOutcomeAction(null));
      }
      return;
    }

    await fetchResponseFromAGUIStream(endpointId(), body);
  };

  // Workbook downloads belong to the user who started them: a user switch (or unmount) aborts every download
  // in flight, so the previous user's file is never saved in the next user's session.
  let pipelineDownloads = new AbortController();
  createEffect(
    on(
      reportScopeKey,
      () => {
        pipelineDownloads.abort();
        pipelineDownloads = new AbortController();
      },
      { defer: true },
    ),
  );
  onCleanup(() => pipelineDownloads.abort());

  const handleCardAction = (card: CardData, action: CardAction, payload: Record<string, any>): void | Promise<void> => {
    if (action.action_id === 'open_reports') {
      const runId = payload.run_id ?? card.data.run_id;
      if (runId) void reports.openReport(String(runId));
      else if (payload.submission_ref ?? card.data.submission_ref) void reports.reconcile(String(payload.submission_ref ?? card.data.submission_ref));
      return;
    }
    if (action.action_id === PIPELINE_DOWNLOAD_ACTION_ID) {
      // A local download, not a chat turn: only the dataset reference leaves the card.
      return downloadPipelineResult({
        ...reportScope(),
        runId: String(payload.run_id ?? card.data.run_id),
        title: typeof card.data.title === 'string' ? card.data.title : undefined,
        admittedAt: typeof card.data.admitted_at === 'string' ? card.data.admitted_at : undefined,
        signal: pipelineDownloads.signal,
      }).catch((error) => {
        if (error instanceof PipelineError && [401, 403].includes(error.status))
          reports.event({ type: 'ack', pipeline_reports: false, authorization_error: true });
        throw error;
      });
    }
    sendCardInteraction({
      card_id: card.card_id,
      action_id: action.action_id,
      payload,
    });
  };

  const handleSelectionConfirm = (card: CardData, option: SelectionOption) => {
    sendCardInteraction({
      card_id: card.card_id,
      action_id: 'select',
      payload: { selected: option.value },
    });
  };

  // Handle form submission
  const handleSubmit = async (value: string | object, action?: IAction | undefined | null, humanInput?: any) => {
    if (typeof value === 'string' && value.trim() === '') {
      const containsFile = previews().filter((item) => !item.mime.startsWith('image') && item.type !== 'audio').length > 0;
      if (!previews().length || (previews().length && containsFile)) {
        return;
      }
    }

    let formData = {};
    if (typeof value === 'object') {
      formData = value;
      value = Object.entries(value)
        .map(([key, value]) => `${key}: ${value}`)
        .join('\n');
    }

    setLoading(true);
    scrollToBottom();

    let uploads: IUploads = previews().map((item) => {
      return {
        data: item.data,
        type: item.type,
        name: item.name,
        mime: item.mime,
      };
    });

    try {
      uploads = await handleFileUploads(uploads);
    } catch (error) {
      handleError('Unable to upload documents', true);
      return;
    }

    clearPreviews();

    setMessages((prevMessages) => {
      const messages: MessageType[] = [...prevMessages, { message: value as string, type: 'userMessage', fileUploads: uploads }];
      addChatMessage(messages);
      return messages;
    });

    const body: IncomingInput = {
      question: value,
      chatId: chatId(),
    };

    if (startInputType() === 'formInput') {
      body.form = formData;
      delete body.question;
    }

    if (uploads && uploads.length > 0) body.uploads = uploads;

    if (props.chatflowConfig) body.overrideConfig = props.chatflowConfig;

    if (leadEmail()) body.leadEmail = leadEmail();

    if (action) body.action = action;

    if (humanInput) body.humanInput = humanInput;

    if (useStreamingTransport()) {
      const streamHandler = isAGUI() ? fetchResponseFromAGUIStream : fetchResponseFromEventStream;
      streamHandler(endpointId(), body);
    } else {
      const result = await sendMessageQuery({
        chatflowid: endpointId(),
        apiHost: props.apiHost,
        apiPath: endpointPath(),
        body,
        onRequest: props.onRequest,
      });

      if (result.data) {
        const data = result.data;

        let text = '';
        if (data.text) text = data.text;
        else if (data.json) text = JSON.stringify(data.json, null, 2);
        else text = JSON.stringify(data, null, 2);

        if (data?.chatId) setChatId(data.chatId);

        playReceiveSound();

        setMessages((prevMessages) => {
          const allMessages = [...cloneDeep(prevMessages)];
          const newMessage = {
            message: text,
            id: data?.chatMessageId,
            sourceDocuments: data?.sourceDocuments,
            usedTools: data?.usedTools,
            fileAnnotations: data?.fileAnnotations,
            agentReasoning: data?.agentReasoning,
            agentFlowExecutedData: data?.agentFlowExecutedData,
            action: data?.action,
            artifacts: data?.artifacts,
            type: 'apiMessage' as messageType,
            feedback: null,
            dateTime: new Date().toISOString(),
          };
          allMessages.push(newMessage);
          addChatMessage(allMessages);
          return allMessages;
        });

        updateMetadata(data, value);

        setLoading(false);
        setUserInput('');
        setUploadedFiles([]);
        scrollToBottom();
      }
      if (result.error) {
        const error = result.error;
        console.error(error);
        if (typeof error === 'object') {
          handleError(`Error: ${error?.message.replaceAll('Error:', ' ')}`);
          return;
        }
        if (typeof error === 'string') {
          handleError(error);
          return;
        }
        handleError();
        return;
      }
    }

    // Update last question to avoid saving base64 data to localStorage
    if (uploads && uploads.length > 0) {
      setMessages((data) => {
        const messages = data.map((item, i) => {
          if (i === data.length - 2 && item.type === 'userMessage') {
            if (item.fileUploads) {
              const fileUploads = item?.fileUploads.map((file) => ({
                type: file.type,
                name: file.name,
                mime: file.mime,
              }));
              return { ...item, fileUploads };
            }
          }
          return item;
        });
        addChatMessage(messages);
        return [...messages];
      });
    }
  };

  const onSubmitResponse = (actionData: any, feedback = '', type = '') => {
    let fbType = feedbackType();
    if (type) {
      fbType = type;
    }
    const question = feedback ? feedback : fbType.charAt(0).toUpperCase() + fbType.slice(1);
    handleSubmit(question, undefined, {
      type: fbType,
      startNodeId: actionData?.nodeId,
      feedback,
    });
  };

  const handleSubmitFeedback = () => {
    if (pendingActionData()) {
      onSubmitResponse(pendingActionData(), feedback());
      setOpenFeedbackDialog(false);
      setFeedback('');
      setPendingActionData(null);
      setFeedbackType('');
    }
  };

  const handleActionClick = async (elem: any, action: IAction | undefined | null) => {
    setUserInput(elem.label);
    setMessages((data) => {
      const updated = data.map((item, i) => {
        if (i === data.length - 1) {
          return { ...item, action: null };
        }
        return item;
      });
      addChatMessage(updated);
      return [...updated];
    });
    if (elem.type.includes('agentflowv2')) {
      const type = elem.type.includes('approve') ? 'proceed' : 'reject';
      setFeedbackType(type);

      if (action && action.data && action.data.input && action.data.input.humanInputEnableFeedback) {
        setPendingActionData(action.data);
        setOpenFeedbackDialog(true);
      } else if (action) {
        onSubmitResponse(action.data, '', type);
      }
    } else {
      handleSubmit(elem.label, action);
    }
  };

  const clearChat = () => {
    try {
      // Through the session owner, not localStorage directly: discarding the id
      // has to notify the live SSE stream, which is subscribed to the old
      // session's event channel until it reconnects.
      resetSessionId(props.chatflowid);
      const vars = (props.chatflowConfig?.vars as any) ?? {};
      setChatId(getOrCreateSessionId(props.chatflowid, vars.customerId?.toString(), vars.userId));
      setUploadedFiles([]);
      const messages: MessageType[] =
        props.showWelcomeMessage ?? true
          ? [
              {
                message: props.welcomeMessage ?? defaultWelcomeMessage,
                type: 'apiMessage',
              },
            ]
          : [];
      if (leadsConfig()?.status && !getLocalStorageChatflow(props.chatflowid)?.lead) {
        messages.push({ message: '', type: 'leadCaptureMessage' });
      }
      setMessages(messages);
    } catch (error: any) {
      const errorData = error.response.data || `${error.response.status}: ${error.response.statusText}`;
      console.error(`error: ${errorData}`);
    }
  };

  onMount(() => {
    if (props.clearChatOnReload) {
      clearChat();
      window.addEventListener('beforeunload', clearChat);
      return () => {
        window.removeEventListener('beforeunload', clearChat);
      };
    }
  });

  // Reset the conversation when the host switches the authenticated user on the
  // same browser ("login as"). Detected purely from the userId prop — a change
  // from one non-empty user to a different one (undefined→user is first
  // hydration, user→same is a token refresh: neither resets). The full blob is
  // wiped (history + lead) so nothing of the previous user survives; clearChat
  // then mints a fresh chatId for the new user and restores the welcome state.
  let lastUserId: string | undefined;
  createEffect(() => {
    const nextUserId = (props.chatflowConfig?.vars as any)?.userId as string | undefined;
    const previousUserId = lastUserId;
    lastUserId = nextUserId;
    if (!previousUserId || !nextUserId || previousUserId === nextUserId) return;
    localStorage.removeItem(`${props.chatflowid}_EXTERNAL`);
    clearChat();
  });

  createEffect(() => {
    if (props.starterPrompts) {
      let prompts: string[];

      if (Array.isArray(props.starterPrompts)) {
        // If starterPrompts is an array
        prompts = props.starterPrompts;
      } else {
        // If starterPrompts is a JSON object
        prompts = Object.values(props.starterPrompts).map((promptObj: { prompt: string }) => promptObj.prompt);
      }

      // Filter out any empty prompts
      return setStarterPrompts(prompts.filter((prompt) => prompt !== ''));
    }
  });

  // Auto scroll chat to bottom (but not during TTS actions)
  createEffect(() => {
    if (messages()) {
      if (messages().length > 1 && !isTTSActionRef) {
        setTimeout(() => {
          chatContainer?.scrollTo(0, chatContainer.scrollHeight);
        }, 400);
      }
    }
  });

  createEffect(() => {
    if (props.fontSize && botContainer) botContainer.style.fontSize = `${props.fontSize}px`;
  });

  // eslint-disable-next-line solid/reactivity
  createEffect(async () => {
    if (props.disclaimer) {
      if (getCookie('chatbotDisclaimer') == 'true') {
        setDisclaimerPopupOpen(false);
      } else {
        setDisclaimerPopupOpen(true);
      }
    } else {
      setDisclaimerPopupOpen(false);
    }

    try {
      const chatMessage = getLocalStorageChatflow(props.chatflowid);
      if (chatMessage && Object.keys(chatMessage).length) {
        if (chatMessage.chatId) setChatId(chatMessage.chatId);
        const savedLead = chatMessage.lead;
        if (savedLead) {
          setIsLeadSaved(!!savedLead);
          setLeadEmail(savedLead.email);
        }
        const loadedMessages: MessageType[] =
          chatMessage?.chatHistory?.length > 0
            ? chatMessage.chatHistory?.map((message: MessageType) => {
                const chatHistory: MessageType = {
                  messageId: message?.messageId,
                  reportMessageId: message.reportMessageId,
                  reportRunId: message.reportRunId,
                  reportScope: message.reportScope,
                  restartConversation: message.restartConversation,
                  message: message.message,
                  type: message.type,
                  rating: message.rating,
                  dateTime: message.dateTime,
                };
                if (message.sourceDocuments) chatHistory.sourceDocuments = message.sourceDocuments;
                if (message.fileAnnotations) chatHistory.fileAnnotations = message.fileAnnotations;
                if (message.fileUploads) chatHistory.fileUploads = message.fileUploads;
                if (message.agentReasoning) chatHistory.agentReasoning = message.agentReasoning;
                if (message.action) chatHistory.action = message.action;
                if (message.artifacts) chatHistory.artifacts = message.artifacts;
                if (message.followUpPrompts) chatHistory.followUpPrompts = message.followUpPrompts;
                if (message.id) chatHistory.id = message.id;
                if (message.card) chatHistory.card = message.card;
                if (message.execution && message.execution.executionData)
                  chatHistory.agentFlowExecutedData =
                    typeof message.execution.executionData === 'string'
                      ? JSON.parse(message.execution.executionData)
                      : message.execution.executionData;
                if (message.agentFlowExecutedData)
                  chatHistory.agentFlowExecutedData =
                    typeof message.agentFlowExecutedData === 'string' ? JSON.parse(message.agentFlowExecutedData) : message.agentFlowExecutedData;
                return chatHistory;
              })
            : [{ message: props.welcomeMessage ?? defaultWelcomeMessage, type: 'apiMessage' }];

        const filteredMessages = loadedMessages.filter((message) => message.type !== 'leadCaptureMessage' && isRestorableMessage(message));
        setMessages([...filteredMessages]);
        if (loadedMessages.some(isPipelineCard)) setLocalStorageChatflow(props.chatflowid, chatMessage.chatId, { chatHistory: filteredMessages });
      }
    } catch (e) {
      // A corrupt stored session must not take the rest of this effect down with it:
      // everything below decides how messages are sent, and never running it would
      // pin the widget to the fallback transport for the page's whole lifetime.
      console.error(e);
      setMessages([{ message: props.welcomeMessage ?? defaultWelcomeMessage, type: 'apiMessage' }]);
    }
    setHistoryLoaded(true);

    // Determine if particular chatflow is available for streaming
    const { data } = await isStreamAvailableQuery({
      chatflowid: props.chatflowid,
      apiHost: props.apiHost,
      onRequest: props.onRequest,
    });

    if (data) {
      setIsChatFlowAvailableToStream(data?.isStreaming ?? false);
    }

    // Get the chatbotConfig
    const result = await getChatbotConfig({
      chatflowid: props.chatflowid,
      apiHost: props.apiHost,
      onRequest: props.onRequest,
    });

    if (result.data) {
      const chatbotConfig = result.data;

      if (chatbotConfig.flowData) {
        const nodes = JSON.parse(chatbotConfig.flowData).nodes ?? [];
        const startNode = nodes.find((node: any) => node.data.name === 'startAgentflow');
        if (startNode) {
          const startInputType = startNode.data.inputs?.startInputType;
          setStartInputType(startInputType);

          const formInputTypes = startNode.data.inputs?.formInputTypes;
          /* example:
          "formInputTypes": [
              {
                "type": "string",
                "label": "From",
                "name": "from",
                "addOptions": ""
              },
              {
                "type": "number",
                "label": "Subject",
                "name": "subject",
                "addOptions": ""
              },
              {
                "type": "boolean",
                "label": "Body",
                "name": "body",
                "addOptions": ""
              },
              {
                "type": "options",
                "label": "Choices",
                "name": "choices",
                "addOptions": [
                  {
                    "option": "choice 1"
                  },
                  {
                    "option": "choice 2"
                  }
                ]
              }
            ]
          */
          if (startInputType === 'formInput' && formInputTypes && formInputTypes.length > 0) {
            for (const formInputType of formInputTypes) {
              if (formInputType.type === 'options') {
                formInputType.options = formInputType.addOptions.map((option: any) => ({
                  label: option.option,
                  name: option.option,
                }));
              }
            }
            setFormInputParams(formInputTypes);
            setFormTitle(startNode.data.inputs?.formTitle);
            setFormDescription(startNode.data.inputs?.formDescription);
          }
        }
      }

      if ((!props.starterPrompts || props.starterPrompts?.length === 0) && chatbotConfig.starterPrompts) {
        const prompts: string[] = [];
        Object.getOwnPropertyNames(chatbotConfig.starterPrompts).forEach((key) => {
          prompts.push(chatbotConfig.starterPrompts[key].prompt);
        });
        setStarterPrompts(prompts.filter((prompt) => prompt !== ''));
      }
      if (chatbotConfig.chatFeedback) {
        const chatFeedbackStatus = chatbotConfig.chatFeedback.status;
        setChatFeedbackStatus(chatFeedbackStatus);
      }
      if (chatbotConfig.uploads) {
        setUploadsConfig(chatbotConfig.uploads);
      }
      if (chatbotConfig.leads) {
        setLeadsConfig(chatbotConfig.leads);
        if (chatbotConfig.leads?.status && !getLocalStorageChatflow(props.chatflowid)?.lead) {
          setMessages((prevMessages) => [...prevMessages, { message: '', type: 'leadCaptureMessage' }]);
        }
      }
      if (chatbotConfig.followUpPrompts) {
        setFollowUpPromptsStatus(chatbotConfig.followUpPrompts.status);
      }
      if (chatbotConfig.fullFileUpload) {
        setFullFileUpload(chatbotConfig.fullFileUpload.status);
        if (chatbotConfig.fullFileUpload?.allowedUploadFileTypes) {
          setFullFileUploadAllowedTypes(chatbotConfig.fullFileUpload?.allowedUploadFileTypes);
        }
      }
      setIsTTSEnabled(!!chatbotConfig.isTTSEnabled);
    }

    // eslint-disable-next-line solid/reactivity
    return () => {
      setUserInput('');
      setUploadedFiles([]);
      setLoading(false);
      setMessages([
        {
          message: props.welcomeMessage ?? defaultWelcomeMessage,
          type: 'apiMessage',
        },
      ]);
    };
  });

  // Auto-message functionality
  createEffect(() => {
    const shouldSendAutoMessage = () => {
      if (!props.autoMessage?.enabled || !props.autoMessage?.message) {
        return false;
      }

      if (!chatId()) {
        return false;
      }

      // Track isChatFlowAvailableToStream to ensure effect runs after initialization
      // This is accessed to create a reactive dependency
      isChatFlowAvailableToStream();

      const autoMessageKey = `autoMessageSent_${props.chatflowid}_${chatId()}`;
      const hasBeenSent = sessionStorage.getItem(autoMessageKey);

      return !hasBeenSent && !loading();
    };

    if (shouldSendAutoMessage()) {
      const autoMessageKey = `autoMessageSent_${props.chatflowid}_${chatId()}`;
      sessionStorage.setItem(autoMessageKey, 'true');

      const messageWithVariables = replaceMessageVariables(props.autoMessage!.message!, chatId());

      setIsWaitingForAutoMessage(true);
      setLoaderVisible(true);
      loaderShowTime = Date.now();

      setTimeout(() => {
        const body: IncomingInput = {
          question: messageWithVariables,
          chatId: chatId(),
        };

        if (props.chatflowConfig) body.overrideConfig = props.chatflowConfig;

        if (useStreamingTransport()) {
          const streamHandler = isAGUI() ? fetchResponseFromAGUIStream : fetchResponseFromEventStream;
          streamHandler(endpointId(), body);
        } else {
          sendMessageQuery({
            chatflowid: endpointId(),
            apiHost: props.apiHost,
            apiPath: endpointPath(),
            body,
            onRequest: props.onRequest,
          }).then((result) => {
            if (result.data) {
              const data = result.data;

              let text = '';
              if (data.text) text = data.text;
              else if (data.json) text = JSON.stringify(data.json, null, 2);
              else text = JSON.stringify(data, null, 2);

              if (data?.chatId) setChatId(data.chatId);

              playReceiveSound();

              setMessages((prevMessages) => {
                const allMessages = [...cloneDeep(prevMessages)];
                const newMessage: MessageType = {
                  messageId: data.chatMessageId,
                  message: text,
                  type: 'apiMessage' as messageType,
                };

                if (data.sourceDocuments) newMessage.sourceDocuments = data.sourceDocuments;
                if (data.fileAnnotations) newMessage.fileAnnotations = data.fileAnnotations;
                if (data.agentReasoning) newMessage.agentReasoning = data.agentReasoning;
                if (data.action) newMessage.action = data.action;
                if (data.artifacts) newMessage.artifacts = data.artifacts;

                allMessages.push(newMessage);
                addChatMessage(allMessages);
                return allMessages;
              });

              if (isWaitingForAutoMessage()) {
                hideAutoMessageLoader();
              }
              setLoading(false);
              scrollToBottom();
            }
          });
        }
      }, 500);
    }
  });

  // TTS sourceBuffer updateend listener management
  let currentSourceBuffer: SourceBuffer | null = null;
  let updateEndHandler: (() => void) | null = null;

  createEffect(() => {
    const streamingState = ttsStreamingState();

    // Remove previous listener if sourceBuffer changed
    if (currentSourceBuffer && currentSourceBuffer !== streamingState.sourceBuffer && updateEndHandler) {
      currentSourceBuffer.removeEventListener('updateend', updateEndHandler);
      currentSourceBuffer = null;
      updateEndHandler = null;
    }

    // Add listener to new sourceBuffer
    if (streamingState.sourceBuffer && streamingState.sourceBuffer !== currentSourceBuffer) {
      const sourceBuffer = streamingState.sourceBuffer;
      currentSourceBuffer = sourceBuffer;

      updateEndHandler = () => {
        setTtsStreamingState((prevState) => ({
          ...prevState,
          isBuffering: false,
        }));
        setTimeout(() => processChunkQueue(), 0);
      };

      sourceBuffer.addEventListener('updateend', updateEndHandler);
    }
  });

  // TTS cleanup on component unmount
  onCleanup(() => {
    cleanupTTSStreaming();
    // Cleanup TTS timeout on unmount
    if (ttsTimeoutRef) {
      clearTimeout(ttsTimeoutRef);
      ttsTimeoutRef = null;
    }
  });

  createEffect(() => {
    if (followUpPromptsStatus() && messages().length > 0) {
      const lastMessage = messages()[messages().length - 1];
      if (lastMessage.type === 'apiMessage' && lastMessage.followUpPrompts) {
        setFollowUpPrompts(JSON.parse(lastMessage.followUpPrompts));
      } else if (lastMessage.type === 'userMessage') {
        setFollowUpPrompts([]);
      }
    }
  });

  const addRecordingToPreviews = (blob: Blob) => {
    let mimeType = '';
    const pos = blob.type.indexOf(';');
    if (pos === -1) {
      mimeType = blob.type;
    } else {
      mimeType = blob.type.substring(0, pos);
    }

    // read blob and add to previews
    const reader = new FileReader();
    reader.readAsDataURL(blob);
    reader.onloadend = () => {
      const base64data = reader.result as FilePreviewData;
      const upload: FilePreview = {
        data: base64data,
        preview: '../assets/wave-sound.jpg',
        type: 'audio',
        name: `audio_${Date.now()}.wav`,
        mime: mimeType,
      };
      setPreviews((prevPreviews) => [...prevPreviews, upload]);
    };
  };

  const isFileAllowedForUpload = (file: File) => {
    let acceptFile = false;
    if (uploadsConfig() && uploadsConfig()?.isImageUploadAllowed && uploadsConfig()?.imgUploadSizeAndTypes) {
      const fileType = file.type;
      const sizeInMB = file.size / 1024 / 1024;
      uploadsConfig()?.imgUploadSizeAndTypes.map((allowed) => {
        if (allowed.fileTypes.includes(fileType) && sizeInMB <= allowed.maxUploadSize) {
          acceptFile = true;
        }
      });
    }
    if (fullFileUpload()) {
      return true;
    }
    if (uploadsConfig() && uploadsConfig()?.isRAGFileUploadAllowed && uploadsConfig()?.fileUploadSizeAndTypes) {
      const fileExt = file.name.split('.').pop();
      if (fileExt) {
        uploadsConfig()?.fileUploadSizeAndTypes.map((allowed) => {
          if (allowed.fileTypes.length === 1 && allowed.fileTypes[0] === '*') {
            acceptFile = true;
          } else if (allowed.fileTypes.includes(`.${fileExt}`)) {
            acceptFile = true;
          }
        });
      }
    }
    if (!acceptFile) {
      alert(`Cannot upload file. Kindly check the allowed file types and maximum allowed size.`);
    }
    return acceptFile;
  };

  const handleFileChange = async (event: FileEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) {
      return;
    }
    const filesList = [];
    const uploadedFiles = [];
    for (const file of files) {
      if (isFileAllowedForUpload(file) === false) {
        return;
      }
      // Only add files
      if (
        !file.type ||
        !uploadsConfig()
          ?.imgUploadSizeAndTypes.map((allowed) => allowed.fileTypes)
          .join(',')
          .includes(file.type)
      ) {
        uploadedFiles.push({ file, type: fullFileUpload() ? 'file:full' : 'file:rag' });
      }
      const reader = new FileReader();
      const { name } = file;
      filesList.push(
        new Promise((resolve) => {
          reader.onload = (evt) => {
            if (!evt?.target?.result) {
              return;
            }
            const { result } = evt.target;
            resolve({
              data: result,
              preview: URL.createObjectURL(file),
              type: 'file',
              name: name,
              mime: file.type,
            });
          };
          reader.readAsDataURL(file);
        }),
      );
    }

    const newFiles = await Promise.all(filesList);
    setUploadedFiles(uploadedFiles);
    setPreviews((prevPreviews) => [...prevPreviews, ...(newFiles as FilePreview[])]);
  };

  const isFileUploadAllowed = () => {
    if (fullFileUpload()) {
      return true;
    } else if (uploadsConfig()?.isRAGFileUploadAllowed) {
      return true;
    }
    return false;
  };

  const handleDrag = (e: DragEvent) => {
    if (uploadsConfig()?.isImageUploadAllowed || isFileUploadAllowed()) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'dragenter' || e.type === 'dragover') {
        setIsDragActive(true);
      } else if (e.type === 'dragleave') {
        setIsDragActive(false);
      }
    }
  };

  const handleDrop = async (e: InputEvent | DragEvent) => {
    if (!uploadsConfig()?.isImageUploadAllowed && !isFileUploadAllowed) {
      return;
    }
    e.preventDefault();
    setIsDragActive(false);
    const files = [];
    const uploadedFiles = [];
    if (e.dataTransfer && e.dataTransfer.files.length > 0) {
      for (const file of e.dataTransfer.files) {
        if (isFileAllowedForUpload(file) === false) {
          return;
        }
        // Only add files
        if (
          !file.type ||
          !uploadsConfig()
            ?.imgUploadSizeAndTypes.map((allowed) => allowed.fileTypes)
            .join(',')
            .includes(file.type)
        ) {
          uploadedFiles.push({ file, type: fullFileUpload() ? 'file:full' : 'file:rag' });
        }
        const reader = new FileReader();
        const { name } = file;
        files.push(
          new Promise((resolve) => {
            reader.onload = (evt) => {
              if (!evt?.target?.result) {
                return;
              }
              const { result } = evt.target;
              let previewUrl;
              if (file.type.startsWith('audio/')) {
                previewUrl = '../assets/wave-sound.jpg';
              } else if (file.type.startsWith('image/')) {
                previewUrl = URL.createObjectURL(file);
              }
              resolve({
                data: result,
                preview: previewUrl,
                type: 'file',
                name: name,
                mime: file.type,
              });
            };
            reader.readAsDataURL(file);
          }),
        );
      }

      const newFiles = await Promise.all(files);
      setUploadedFiles(uploadedFiles);
      setPreviews((prevPreviews) => [...prevPreviews, ...(newFiles as FilePreview[])]);
    }

    if (e.dataTransfer && e.dataTransfer.items) {
      for (const item of e.dataTransfer.items) {
        if (item.kind === 'string' && item.type.match('^text/uri-list')) {
          item.getAsString((s: string) => {
            const upload: FilePreview = {
              data: s,
              preview: s,
              type: 'url',
              name: s.substring(s.lastIndexOf('/') + 1),
              mime: '',
            };
            setPreviews((prevPreviews) => [...prevPreviews, upload]);
          });
        } else if (item.kind === 'string' && item.type.match('^text/html')) {
          item.getAsString((s: string) => {
            if (s.indexOf('href') === -1) return;
            //extract href
            const start = s.substring(s.indexOf('href') + 6);
            const hrefStr = start.substring(0, start.indexOf('"'));

            const upload: FilePreview = {
              data: hrefStr,
              preview: hrefStr,
              type: 'url',
              name: hrefStr.substring(hrefStr.lastIndexOf('/') + 1),
              mime: '',
            };
            setPreviews((prevPreviews) => [...prevPreviews, upload]);
          });
        }
      }
    }
  };

  const handleDeletePreview = (itemToDelete: FilePreview) => {
    if (itemToDelete.type === 'file') {
      URL.revokeObjectURL(itemToDelete.preview); // Clean up for file
    }
    setPreviews(previews().filter((item) => item !== itemToDelete));
  };

  const onMicrophoneClicked = () => {
    setIsRecording(true);
    startAudioRecording(setIsRecording, setRecordingNotSupported, setElapsedTime);
  };

  const onRecordingCancelled = () => {
    if (!recordingNotSupported) cancelAudioRecording();
    setIsRecording(false);
    setRecordingNotSupported(false);
  };

  const onRecordingStopped = async () => {
    setIsLoadingRecording(true);
    stopAudioRecording(addRecordingToPreviews);
  };

  const getInputDisabled = (): boolean => {
    const messagesArray = messages();
    const disabled =
      loading() ||
      Object.keys(activeTasks()).length > 0 ||
      !props.chatflowid ||
      (leadsConfig()?.status && !isLeadSaved()) ||
      (messagesArray.length > 0 &&
        messagesArray[messagesArray.length - 1].action &&
        Object.keys(messagesArray[messagesArray.length - 1].action as any).length > 0);
    if (disabled) {
      return true;
    }
    return false;
  };

  /**
   * Quick actions need the composer's eligibility rule plus terms the composer does
   * not need:
   *  - isRecording: the composer swaps <TextInput> out entirely while recording, so
   *    getInputDisabled never had to cover it. A permanently mounted row does.
   *  - draft / previews: an action must not hijack pending attachments or destroy a
   *    typed draft that turn completion would clear.
   * getInputDisabled itself is deliberately NOT extended — it drives the text input,
   * so a draft term in it would disable typing after the first character.
   */
  const quickActionsDisabled = (): boolean => getInputDisabled() || isRecording() || userInput().trim() !== '' || previews().length > 0;

  // TTS Functions
  const processChunkQueue = () => {
    const currentState = ttsStreamingState();
    if (!currentState.sourceBuffer || currentState.sourceBuffer.updating || currentState.chunkQueue.length === 0) {
      return;
    }

    const chunk = currentState.chunkQueue[0];
    if (!chunk) return;

    try {
      currentState.sourceBuffer.appendBuffer(chunk);
      setTtsStreamingState((prevState) => ({
        ...prevState,
        chunkQueue: prevState.chunkQueue.slice(1),
        isBuffering: true,
      }));
    } catch (error) {
      console.error('Error appending chunk to buffer:', error);
    }
  };

  const handleTTSStart = (data: { chatMessageId: string; format: string }) => {
    setTTSAction(true);

    // Ensure complete cleanup before starting new TTS
    stopAllTTS();

    setIsTTSLoading((prevState) => ({
      ...prevState,
      [data.chatMessageId]: true,
    }));

    setMessages((prevMessages) => {
      const allMessages = [...cloneDeep(prevMessages)];
      const lastMessage = allMessages[allMessages.length - 1];
      if (lastMessage.type === 'userMessage') return allMessages;
      const existingId = lastMessage.id || lastMessage.messageId;
      if (!existingId) {
        allMessages[allMessages.length - 1].id = data.chatMessageId;
      } else if (!lastMessage.id) {
        allMessages[allMessages.length - 1].id = existingId;
      }
      return allMessages;
    });

    setTtsStreamingState({
      mediaSource: null,
      sourceBuffer: null,
      audio: null,
      chunkQueue: [],
      isBuffering: false,
      audioFormat: data.format,
      abortController: null,
    });

    setTimeout(() => initializeTTSStreaming(data), 100);
  };

  const handleTTSDataChunk = (base64Data: string) => {
    try {
      const audioBuffer = Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));

      setTtsStreamingState((prevState) => {
        const newState = {
          ...prevState,
          chunkQueue: [...prevState.chunkQueue, audioBuffer],
        };

        // Schedule processing after state update
        if (prevState.sourceBuffer && !prevState.sourceBuffer.updating) {
          setTimeout(() => processChunkQueue(), 0);
        }

        return newState;
      });
    } catch (error) {
      console.error('Error handling TTS data chunk:', error);
    }
  };

  const handleTTSEnd = () => {
    const currentState = ttsStreamingState();
    if (currentState.mediaSource && currentState.mediaSource.readyState === 'open') {
      try {
        // Process any remaining chunks first
        if (currentState.sourceBuffer && currentState.chunkQueue.length > 0 && !currentState.sourceBuffer.updating) {
          const remainingChunks = [...currentState.chunkQueue];
          remainingChunks.forEach((chunk, index) => {
            setTimeout(() => {
              const state = ttsStreamingState();
              if (state.sourceBuffer && !state.sourceBuffer.updating) {
                try {
                  state.sourceBuffer.appendBuffer(chunk);
                  if (index === remainingChunks.length - 1) {
                    setTimeout(() => {
                      const finalState = ttsStreamingState();
                      if (finalState.mediaSource && finalState.mediaSource.readyState === 'open') {
                        finalState.mediaSource.endOfStream();
                      }
                    }, 100);
                  }
                } catch (error) {
                  console.error('Error appending remaining chunk:', error);
                }
              }
            }, index * 50);
          });

          setTtsStreamingState((prevState) => ({
            ...prevState,
            chunkQueue: [],
          }));
        } else if (currentState.sourceBuffer && !currentState.sourceBuffer.updating) {
          currentState.mediaSource.endOfStream();
        } else if (currentState.sourceBuffer) {
          const handleFinalUpdateEnd = () => {
            const finalState = ttsStreamingState();
            if (finalState.mediaSource && finalState.mediaSource.readyState === 'open') {
              finalState.mediaSource.endOfStream();
            }
          };
          currentState.sourceBuffer.addEventListener('updateend', handleFinalUpdateEnd, { once: true });
        }
      } catch (error) {
        console.error('Error ending TTS stream:', error);
      }
    }
  };

  const initializeTTSStreaming = (data: { chatMessageId: string; format: string }) => {
    try {
      const mediaSource = new MediaSource();
      const audio = new Audio();

      // Pre-configure audio element
      audio.preload = 'none';
      audio.autoplay = false;

      audio.src = URL.createObjectURL(mediaSource);

      const sourceOpenHandler = () => {
        try {
          const mimeType = data.format === 'mp3' ? 'audio/mpeg' : 'audio/mpeg';

          // Check if MediaSource supports the MIME type
          if (!MediaSource.isTypeSupported(mimeType)) {
            console.error('MediaSource does not support MIME type:', mimeType);
            return;
          }

          const sourceBuffer = mediaSource.addSourceBuffer(mimeType);

          setTtsStreamingState((prevState) => ({
            ...prevState,
            mediaSource,
            sourceBuffer,
            audio,
          }));

          // Start audio playback
          audio.play().catch((playError) => {
            console.error('Error starting audio playback:', playError);
            // Cleanup on play error
            cleanupTTSStreaming();
          });
        } catch (error) {
          console.error('Error setting up source buffer:', error);
          console.error('MediaSource readyState:', mediaSource.readyState);
          // Cleanup on error
          cleanupTTSStreaming();
        }
      };

      const playingHandler = () => {
        setIsTTSLoading((prevState) => {
          const newState = { ...prevState };
          delete newState[data.chatMessageId];
          return newState;
        });
        setIsTTSPlaying((prevState) => ({
          ...prevState,
          [data.chatMessageId]: true,
        }));
      };

      const endedHandler = () => {
        setIsTTSPlaying((prevState) => {
          const newState = { ...prevState };
          delete newState[data.chatMessageId];
          return newState;
        });
        cleanupTTSStreaming();
      };

      const errorHandler = (event: Event) => {
        console.error('Audio error during TTS playback:', event);
        setIsTTSLoading((prev) => {
          const newState = { ...prev };
          delete newState[data.chatMessageId];
          return newState;
        });
        setIsTTSPlaying((prev) => {
          const newState = { ...prev };
          delete newState[data.chatMessageId];
          return newState;
        });
        cleanupTTSStreaming();
      };

      mediaSource.addEventListener('sourceopen', sourceOpenHandler);
      audio.addEventListener('playing', playingHandler);
      audio.addEventListener('ended', endedHandler);
      audio.addEventListener('error', errorHandler);
    } catch (error) {
      console.error('Error initializing TTS streaming:', error);
      // Ensure cleanup on initialization error
      setIsTTSLoading((prev) => {
        const newState = { ...prev };
        delete newState[data.chatMessageId];
        return newState;
      });
    }
  };

  const cleanupTTSStreaming = () => {
    const currentState = ttsStreamingState();

    if (currentState.abortController) {
      currentState.abortController.abort();
    }

    if (currentState.audio) {
      currentState.audio.pause();
      currentState.audio.currentTime = 0;
      currentState.audio.removeAttribute('src');
      currentState.audio.load(); // Force reload to clear buffer
      if (currentState.audio.src) {
        URL.revokeObjectURL(currentState.audio.src);
      }
      // Remove all event listeners
      currentState.audio.removeEventListener('playing', () => console.log('Playing'));
      currentState.audio.removeEventListener('ended', () => console.log('Ended'));
    }

    if (currentState.sourceBuffer) {
      // Clear any pending data in the source buffer
      if (currentState.sourceBuffer.updating) {
        try {
          currentState.sourceBuffer.abort();
        } catch (e) {
          // Ignore abort errors
        }
      }

      // Remove buffered data if possible
      try {
        if (currentState.sourceBuffer.buffered.length > 0) {
          const start = currentState.sourceBuffer.buffered.start(0);
          const end = currentState.sourceBuffer.buffered.end(currentState.sourceBuffer.buffered.length - 1);
          currentState.sourceBuffer.remove(start, end);
        }
      } catch (e) {
        // Ignore remove errors during cleanup
      }

      // Remove update listeners
      if (currentState.sourceBuffer.onupdateend) {
        currentState.sourceBuffer.removeEventListener('updateend', currentState.sourceBuffer.onupdateend);
        currentState.sourceBuffer.onupdateend = null;
      }
    }

    if (currentState.mediaSource) {
      if (currentState.mediaSource.readyState === 'open') {
        try {
          // Remove source buffers before ending stream
          if (currentState.sourceBuffer && currentState.mediaSource.sourceBuffers.length > 0) {
            currentState.mediaSource.removeSourceBuffer(currentState.sourceBuffer);
          }
          currentState.mediaSource.endOfStream();
        } catch (e) {
          // Ignore errors during cleanup
        }
      }
      // Remove source open event listeners
      currentState.mediaSource.removeEventListener('sourceopen', () => console.log('removed source open event listener'));
    }

    setTtsStreamingState({
      mediaSource: null,
      sourceBuffer: null,
      audio: null,
      chunkQueue: [],
      isBuffering: false,
      audioFormat: null,
      abortController: null,
    });
  };

  const cleanupTTSForMessage = (messageId: string) => {
    const audioElements = ttsAudio();
    if (audioElements[messageId]) {
      audioElements[messageId].pause();
      audioElements[messageId].currentTime = 0;
      // Force cleanup of audio element
      audioElements[messageId].src = '';
      audioElements[messageId].load();
      setTtsAudio((prev) => {
        const newState = { ...prev };
        delete newState[messageId];
        return newState;
      });
    }

    // Always cleanup streaming state when stopping any TTS
    const streamingState = ttsStreamingState();
    if (streamingState.audio || streamingState.mediaSource || streamingState.sourceBuffer) {
      cleanupTTSStreaming();
    }

    setIsTTSPlaying((prev) => {
      const newState = { ...prev };
      delete newState[messageId];
      return newState;
    });

    setIsTTSLoading((prev) => {
      const newState = { ...prev };
      delete newState[messageId];
      return newState;
    });
  };

  const handleTTSStop = async (messageId: string) => {
    setTTSAction(true);

    // Abort TTS request if active
    try {
      await abortTTSQuery({
        apiHost: props.apiHost,
        body: {
          chatflowId: props.chatflowid,
          chatId: chatId(),
          chatMessageId: messageId,
        },
        onRequest: props.onRequest,
      });
    } catch (error) {
      console.warn(`Error aborting TTS for message ${messageId}:`, error);
    }

    cleanupTTSForMessage(messageId);
  };

  const stopAllTTS = () => {
    const audioElements = ttsAudio();
    Object.keys(audioElements).forEach((messageId) => {
      if (audioElements[messageId]) {
        audioElements[messageId].pause();
        audioElements[messageId].currentTime = 0;
        // Force cleanup of each audio element
        audioElements[messageId].src = '';
        audioElements[messageId].load();
      }
    });
    setTtsAudio({});

    const streamingState = ttsStreamingState();
    if (streamingState.abortController) {
      streamingState.abortController.abort();
    }

    // Always cleanup streaming state
    cleanupTTSStreaming();

    setIsTTSPlaying({});
    setIsTTSLoading({});
  };

  const handleTTSAbortAll = async () => {
    const activeTTSMessages = Object.keys(isTTSLoading()).concat(Object.keys(isTTSPlaying()));
    for (const messageId of activeTTSMessages) {
      try {
        await abortTTSQuery({
          apiHost: props.apiHost,
          body: {
            chatflowId: props.chatflowid,
            chatId: chatId(),
            chatMessageId: messageId,
          },
          onRequest: props.onRequest,
        });
      } catch (error) {
        console.warn(`Error aborting TTS for message ${messageId}:`, error);
      }
    }
  };

  const handleTTSClick = async (messageId: string, messageText: string) => {
    const loadingState = isTTSLoading();
    if (loadingState[messageId]) return;

    const playingState = isTTSPlaying();
    const audioElement = ttsAudio()[messageId];
    if (playingState[messageId] || audioElement) {
      await handleTTSStop(messageId);
      return;
    }

    setTTSAction(true);

    // Ensure complete cleanup before starting new TTS
    await handleTTSAbortAll();
    stopAllTTS();

    handleTTSStart({ chatMessageId: messageId, format: 'mp3' });

    try {
      const abortController = new AbortController();
      setTtsStreamingState((prev) => ({ ...prev, abortController }));

      const response = await generateTTSQuery({
        apiHost: props.apiHost,
        body: {
          chatId: chatId(),
          chatflowId: props.chatflowid,
          chatMessageId: messageId,
          text: messageText,
        },
        onRequest: props.onRequest,
        signal: abortController.signal,
      });

      if (!response.ok) {
        throw new Error(`TTS request failed: ${response.status}`);
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (reader) {
        let buffer = '';
        let done = false;
        while (!done) {
          if (abortController.signal.aborted) {
            break;
          }

          const result = await reader.read();
          done = result.done;
          if (done) break;

          const value = result.value;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (line.trim() && line.startsWith('data: ')) {
              try {
                const eventData = line.slice(6);
                if (eventData === '[DONE]') break;

                const event = JSON.parse(eventData);
                switch (event.event) {
                  case 'tts_start':
                    break;
                  case 'tts_data':
                    if (!abortController.signal.aborted) {
                      handleTTSDataChunk(event.data.audioChunk);
                    }
                    break;
                  case 'tts_end':
                    if (!abortController.signal.aborted) {
                      handleTTSEnd();
                    }
                    break;
                }
              } catch (parseError) {
                console.error('Error parsing SSE event:', parseError);
              }
            }
          }
        }
      }
    } catch (error: any) {
      if (error.name === 'AbortError') {
        cleanupTTSForMessage(messageId);
      } else {
        console.error('Error with TTS:', error);
        // Show error feedback to user
        setIsTTSLoading((prev) => {
          const newState = { ...prev };
          delete newState[messageId];
          return newState;
        });
        setIsTTSPlaying((prev) => {
          const newState = { ...prev };
          delete newState[messageId];
          return newState;
        });
        cleanupTTSForMessage(messageId);
      }
    } finally {
      setIsTTSLoading((prev) => {
        const newState = { ...prev };
        delete newState[messageId];
        return newState;
      });
    }
  };

  const handleTTSAbort = (data: { chatMessageId: string }) => {
    const messageId = data.chatMessageId;
    cleanupTTSForMessage(messageId);
  };

  createEffect(
    // listen for changes in previews
    on(previews, (uploads) => {
      // wait for audio recording to load and then send
      const containsAudio = uploads.filter((item) => item.type === 'audio').length > 0;
      if (uploads.length >= 1 && containsAudio) {
        setIsRecording(false);
        setRecordingNotSupported(false);
        promptClick('');
      }

      return () => {
        setPreviews([]);
      };
    }),
  );

  const previewDisplay = (item: FilePreview) => {
    if (item.mime.startsWith('image/')) {
      return (
        <button
          class="group w-12 h-12 flex items-center justify-center relative rounded-[10px] overflow-hidden transition-colors duration-200"
          onClick={() => handleDeletePreview(item)}
        >
          <img class="w-full h-full bg-cover" src={item.data as string} />
          <span class="absolute hidden group-hover:flex items-center justify-center z-10 w-full h-full top-0 left-0 bg-black/10 rounded-[10px] transition-colors duration-200">
            <TrashIcon />
          </span>
        </button>
      );
    } else if (item.mime.startsWith('audio/')) {
      return (
        <div
          class={`inline-flex basis-auto flex-grow-0 flex-shrink-0 justify-between items-center rounded-xl h-12 p-1 mr-1 bg-gray-500`}
          style={{
            width: `${chatContainer ? (botProps.isFullPage ? chatContainer?.offsetWidth / 4 : chatContainer?.offsetWidth / 2) : '200'}px`,
          }}
        >
          <audio class="block bg-cover bg-center w-full h-full rounded-none text-transparent" controls src={item.data as string} />
          <button class="w-7 h-7 flex items-center justify-center bg-transparent p-1" onClick={() => handleDeletePreview(item)}>
            <TrashIcon color="white" />
          </button>
        </div>
      );
    } else {
      return <FilePreview disabled={getInputDisabled()} item={item} onDelete={() => handleDeletePreview(item)} />;
    }
  };

  return (
    <>
      <ReportsPanel
        controller={reports}
        anchor={() => botContainer}
        mount={props.overlayMount}
        visible={props.chatOpened?.() ?? true}
        background={props.backgroundColor}
        color={props.botMessage?.textColor}
        accent={props.textInput?.sendButtonColor}
        onRetry={(title) => setUserInput(`Please create a fresh report: ${title}`)}
      />
      {startInputType() === 'formInput' && messages().length === 1 ? (
        <FormInputView
          title={formTitle()}
          description={formDescription()}
          inputParams={formInputParams()}
          onSubmit={(formData) => handleSubmit(formData)}
          parentBackgroundColor={props?.backgroundColor}
          backgroundColor={props?.formBackgroundColor}
          textColor={props?.formTextColor || props.botMessage?.textColor}
          sendButtonColor={props.textInput?.sendButtonColor}
          fontSize={props.fontSize}
        />
      ) : (
        <div
          ref={botContainer}
          dir={isRtl() ? 'rtl' : 'ltr'}
          class={'relative flex w-full h-full text-base overflow-hidden bg-cover bg-center flex-col items-center chatbot-container ' + props.class}
          onDragEnter={handleDrag}
        >
          {isDragActive() && (
            <div
              class="absolute top-0 left-0 bottom-0 right-0 w-full h-full z-50"
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragEnd={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
            />
          )}
          {isDragActive() && (uploadsConfig()?.isImageUploadAllowed || isFileUploadAllowed()) && (
            <div
              class="absolute top-0 left-0 bottom-0 right-0 flex flex-col items-center justify-center bg-black/60 backdrop-blur-sm text-white z-40 gap-2 border-2 border-dashed"
              style={{ 'border-color': props.bubbleBackgroundColor }}
            >
              <h2 class="text-xl font-semibold">Drop here to upload</h2>
              <For each={[...(uploadsConfig()?.imgUploadSizeAndTypes || []), ...(uploadsConfig()?.fileUploadSizeAndTypes || [])]}>
                {(allowed) => {
                  return (
                    <>
                      <span>{allowed.fileTypes?.join(', ')}</span>
                      {allowed.maxUploadSize && <span>Max Allowed Size: {allowed.maxUploadSize} MB</span>}
                    </>
                  );
                }}
              </For>
            </div>
          )}

          <Show when={isWaitingForAutoMessage()}>
            <LoaderOverlay themeColor={props.bubbleBackgroundColor} isVisible={loaderVisible()} />
          </Show>

          {props.showTitle ? (
            <div
              class={'flex flex-row items-center w-full absolute top-0 left-0 z-10' + (props.titleHeight ? '' : ' h-[56px]')}
              style={{
                ...(props.titleHeight ? { height: `${props.titleHeight}px` } : {}),
                background: props.titleBackgroundColor || props.bubbleBackgroundColor || defaultTitleBackgroundColor,
                color: props.titleTextColor || props.bubbleTextColor || defaultBackgroundColor,
                'border-top-left-radius': props.isFullPage || props.squareCorners ? '0px' : `${props.cornerRadius ?? 20}px`,
                'border-top-right-radius': props.isFullPage || props.squareCorners ? '0px' : `${props.cornerRadius ?? 20}px`,
                ...(props.header
                  ? { 'border-bottom': `1px solid ${props.header.borderColor ?? '#E9EAEB'}`, gap: '8px', 'padding-inline-end': '16px' }
                  : {}),
                'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
              }}
            >
              <Show when={props.titleAvatarSrc}>
                <>
                  <div style={{ width: '15px' }} />
                  <Avatar initialAvatarSrc={props.titleAvatarSrc} />
                </>
              </Show>
              <Show when={titleText()}>
                <span
                  class={'whitespace-pre-wrap font-semibold max-w-full' + (props.header ? ' ps-4 truncate min-w-0' : ' px-3')}
                  style={{
                    'font-size': `${props.header?.fontSize ?? 16}px`,
                    ...(props.header?.fontWeight ? { 'font-weight': props.header.fontWeight } : {}),
                  }}
                >
                  {titleText()}
                </span>
              </Show>
              <Show when={isAGUI()}>
                <div
                  style={{
                    width: '8px',
                    height: '8px',
                    'border-radius': '50%',
                    'background-color': stream.streamConnected() ? '#22c55e' : '#94a3b8',
                    transition: 'background-color 0.3s ease',
                    'flex-shrink': '0',
                  }}
                  title={stream.streamConnected() ? 'Connected' : 'Disconnected'}
                />
              </Show>
              <div style={{ flex: 1 }} />
              <Show when={isAGUI()}>
                <AnnouncementsButton
                  apiHost={props.apiHost ?? ''}
                  userId={((props.chatflowConfig?.vars as any)?.userId as string) ?? ''}
                  agentId={props.agentId ?? props.chatflowid ?? ''}
                  userToken={((props.chatflowConfig?.vars as any)?.userToken as string) ?? ''}
                  registerStreamHandler={stream.registerStreamHandler}
                  color={props.header ? props.header.iconColor || '#535862' : props.titleTextColor || props.bubbleTextColor}
                  outlinedBorderColor={props.header ? props.header.buttonBorderColor ?? '#D5D7DA' : undefined}
                  overlayMount={props.overlayMount}
                  controller={props.announceController}
                  chatOpened={props.chatOpened}
                />
              </Show>
              <Show when={reports.enabled()}>
                <button
                  type="button"
                  data-reports-button
                  class="flex items-center gap-1 p-2"
                  aria-label="Reports"
                  aria-expanded={reports.open()}
                  onClick={() => (reports.open() ? reports.setOpen(false) : reports.openReport())}
                >
                  <ReportsIcon />
                  <Show when={(reports.counts().queued ?? 0) + (reports.counts().running ?? 0)}>
                    <span>{(reports.counts().queued ?? 0) + (reports.counts().running ?? 0)}</span>
                  </Show>
                </button>
              </Show>
              <Show
                when={props.header}
                fallback={
                  <DeleteButton
                    sendButtonColor={props.bubbleTextColor}
                    type="button"
                    isDisabled={messages().length === 1}
                    class="my-2 ml-2"
                    on:click={clearChat}
                  >
                    <span style={{ 'font-family': 'Poppins, sans-serif' }}>Clear</span>
                  </DeleteButton>
                }
              >
                {/* Same look as the ⋮ menu button beside it. */}
                <button
                  type="button"
                  title={props.header?.labels?.clear ?? 'Reset Chat'}
                  aria-label={props.header?.labels?.clear ?? 'Reset Chat'}
                  disabled={messages().length === 1}
                  onClick={clearChat}
                  style={{
                    display: 'flex',
                    'align-items': 'center',
                    'justify-content': 'center',
                    width: '36px',
                    height: '36px',
                    'flex-shrink': '0',
                    border: `1px solid ${props.header?.buttonBorderColor ?? '#D5D7DA'}`,
                    'border-radius': '8px',
                    'box-shadow': '0 1px 2px rgba(10, 13, 18, 0.05)',
                    background: 'var(--fw-surface-raised, #FFFFFF)',
                    color: props.header?.iconColor || '#535862',
                    cursor: messages().length === 1 ? 'not-allowed' : 'pointer',
                    opacity: messages().length === 1 ? '0.5' : '1',
                  }}
                >
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.67"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4" />
                    <path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" />
                  </svg>
                </button>
              </Show>
              <Show when={props.header && props.onSwitchLayout}>
                <HeaderMenu
                  header={props.header as HeaderTheme}
                  iconColor={props.header?.iconColor || '#535862'}
                  currentLayout={props.currentLayout}
                  onSwitchLayout={props.onSwitchLayout}
                />
              </Show>
              <Show when={props.showCloseInTitle && props.closeBot}>
                <button
                  type="button"
                  aria-label={props.header?.labels?.close ?? 'Close'}
                  title={props.header?.labels?.close ?? 'Close'}
                  onClick={() => props.closeBot?.()}
                  style={{
                    display: 'flex',
                    'align-items': 'center',
                    'justify-content': 'center',
                    width: '24px',
                    height: '24px',
                    padding: '0',
                    border: 'none',
                    background: 'transparent',
                    color: props.header?.iconColor || '#535862',
                    cursor: 'pointer',
                  }}
                >
                  <svg width="24" height="24" viewBox="-5 -5 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M8.41424 7.0002L13.7072 1.70725C14.0982 1.31625 14.0982 0.68425 13.7072 0.29325C13.3162 -0.09775 12.6842 -0.09775 12.2932 0.29325L7.00024 5.5862L1.70725 0.29325C1.31625 -0.09775 0.68425 -0.09775 0.29325 0.29325C-0.09775 0.68425 -0.09775 1.31625 0.29325 1.70725L5.58624 7.0002L0.29325 12.2933C-0.09775 12.6842 -0.09775 13.3162 0.29325 13.7072C0.48825 13.9022 0.74425 14.0002 1.00025 14.0002C1.25625 14.0002 1.51225 13.9022 1.70725 13.7072L7.00024 8.4143L12.2932 13.7072C12.4882 13.9022 12.7442 14.0002 13.0002 14.0002C13.2562 14.0002 13.5122 13.9022 13.7072 13.7072C14.0982 13.3162 14.0982 12.6842 13.7072 12.2933L8.41424 7.0002Z" />
                  </svg>
                </button>
              </Show>
            </div>
          ) : null}
          <div class="flex flex-col w-full h-full min-h-0 overflow-hidden justify-start z-0">
            <div
              ref={chatContainer}
              class={
                'overflow-y-scroll flex flex-col flex-grow min-h-0 min-w-full w-full px-3 relative scrollable-container chatbot-chat-view scroll-smooth' +
                (props.titleHeight ? '' : ' pt-[70px]')
              }
              style={props.titleHeight ? { 'padding-top': `${props.titleHeight + 14}px` } : undefined}
            >
              <Show when={reports.refusal()}>
                <p class="rounded border px-3 py-2 mb-2 text-sm" role="alert">
                  {reports.refusal()}
                </p>
              </Show>
              <For each={[...messages()]}>
                {(message, index) => {
                  return (
                    <>
                      {message.type === 'userMessage' && (
                        <GuestBubble
                          message={message}
                          apiHost={props.apiHost}
                          chatflowid={props.chatflowid}
                          chatId={chatId()}
                          backgroundColor={props.userMessage?.backgroundColor}
                          textColor={props.userMessage?.textColor}
                          borderRadius={props.userMessage?.borderRadius}
                          padding={props.userMessage?.padding}
                          boxShadow={props.userMessage?.boxShadow}
                          bubbleFontSize={props.userMessage?.fontSize}
                          showAvatar={props.userMessage?.showAvatar}
                          avatarSrc={props.userMessage?.avatarSrc}
                          fontSize={props.fontSize}
                          renderHTML={props.renderHTML}
                        />
                      )}
                      {message.type === 'apiMessage' &&
                        (!isChartCaption(index()) || (props.showAgentMessages && !!message.agentReasoning?.length)) && (
                          <BotBubble
                            message={isChartCaption(index()) ? { ...message, message: '' } : message}
                            fileAnnotations={message.fileAnnotations}
                            chatflowid={props.chatflowid}
                            chatId={chatId()}
                            apiHost={props.apiHost}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            borderRadius={props.botMessage?.borderRadius}
                            padding={props.botMessage?.padding}
                            boxShadow={props.botMessage?.boxShadow}
                            bubbleFontSize={props.botMessage?.fontSize}
                            feedbackColor={props.feedback?.color}
                            showAvatar={props.botMessage?.showAvatar}
                            avatarSrc={props.botMessage?.avatarSrc}
                            chatFeedbackStatus={chatFeedbackStatus()}
                            fontSize={props.fontSize}
                            isLoading={loading() && index() === messages().length - 1}
                            showAgentMessages={props.showAgentMessages}
                            handleActionClick={(elem, action) => handleActionClick(elem, action)}
                            sourceDocsTitle={props.sourceDocsTitle}
                            handleSourceDocumentsClick={(sourceDocuments) => {
                              setSourcePopupSrc(sourceDocuments);
                              setSourcePopupOpen(true);
                            }}
                            dateTimeToggle={props.dateTimeToggle}
                            renderHTML={props.renderHTML}
                            isTTSEnabled={isTTSEnabled()}
                            isTTSLoading={isTTSLoading()}
                            isTTSPlaying={isTTSPlaying()}
                            handleTTSClick={handleTTSClick}
                            handleTTSStop={handleTTSStop}
                          />
                        )}
                      <Show when={message.restartConversation}>
                        <button
                          type="button"
                          class="self-start rounded border px-3 py-1 mb-2 text-sm"
                          onClick={() => {
                            const draft = userInput();
                            clearChat();
                            setUserInput(draft);
                          }}
                        >
                          Start new chat
                        </button>
                      </Show>
                      <Show when={message.reportRunId && reports.enabled()}>
                        <button
                          type="button"
                          class="report-open-button self-start mb-2"
                          style={{ '--report-accent': props.textInput?.sendButtonColor ?? '#3b81f6' }}
                          onClick={() => reports.openReport(message.reportRunId)}
                        >
                          <ReportsIcon />
                          Open report
                        </button>
                      </Show>
                      {message.type === 'leadCaptureMessage' && leadsConfig()?.status && !getLocalStorageChatflow(props.chatflowid)?.lead && (
                        <LeadCaptureBubble
                          message={message}
                          chatflowid={props.chatflowid}
                          chatId={chatId()}
                          apiHost={props.apiHost}
                          backgroundColor={props.botMessage?.backgroundColor}
                          textColor={props.botMessage?.textColor}
                          fontSize={props.fontSize}
                          showAvatar={props.botMessage?.showAvatar}
                          avatarSrc={props.botMessage?.avatarSrc}
                          leadsConfig={leadsConfig()}
                          sendButtonColor={props.textInput?.sendButtonColor}
                          isLeadSaved={isLeadSaved()}
                          setIsLeadSaved={setIsLeadSaved}
                          setLeadEmail={setLeadEmail}
                        />
                      )}
                      {message.type === 'cardMessage' && message.card?.type_id === 'entity' && (
                        <div class="flex justify-center mb-2">
                          <EntityCardBubble
                            card={message.card}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            fontSize={props.fontSize}
                            onAction={handleCardAction}
                          />
                        </div>
                      )}
                      {message.type === 'cardMessage' && message.card?.type_id === 'chart' && (
                        <div class="flex justify-center mb-2">
                          <ChartCardBubble
                            card={message.card}
                            caption={chartCaption(index())}
                            onDrill={(question) => {
                              if (!loading()) handleSubmit(question);
                            }}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            fontSize={props.fontSize}
                          />
                        </div>
                      )}
                      {message.type === 'cardMessage' && message.card?.type_id === 'selection' && (
                        <div class="flex justify-center mb-2">
                          <SelectionCardBubble
                            card={message.card}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            fontSize={props.fontSize}
                            accentColor={props.textInput?.sendButtonColor}
                            onSelect={handleSelectionConfirm}
                          />
                        </div>
                      )}
                      {message.type === 'cardMessage' && message.card?.type_id === 'progress' && (
                        <div class="flex justify-center mb-2">
                          <ProgressCardBubble
                            card={message.card}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            fontSize={props.fontSize}
                            onAction={handleCardAction}
                          />
                        </div>
                      )}
                      {message.type === 'cardMessage' && (message.card?.type_id === 'bulk_progress' || message.card?.type_id === 'bulk_summary') && (
                        <div class="flex justify-center mb-2">
                          <BulkCardBubble
                            card={message.card}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            fontSize={props.fontSize}
                            accentColor={props.textInput?.sendButtonColor}
                            onAction={handleCardAction}
                          />
                        </div>
                      )}
                      {message.type === 'cardMessage' && message.card?.type_id === 'confirm' && (
                        <div class="flex justify-center mb-2">
                          <ConfirmCardBubble
                            card={message.card}
                            backgroundColor={props.botMessage?.backgroundColor}
                            textColor={props.botMessage?.textColor}
                            fontSize={props.fontSize}
                            onAction={(actionId, waitId) => {
                              // Persist resolution into card.data so it survives
                              // cloneDeep-induced remounts during LLM streaming.
                              // On Cancel, also mark the active tool call as
                              // 'cancelled' so the persistent ToolCallBubble
                              // marker reflects the user's choice immediately.
                              const targetCardId = message.card!.card_id;
                              setMessages((prev) => {
                                const updated = [...cloneDeep(prev)];
                                for (const msg of updated) {
                                  if (msg.card?.card_id === targetCardId) {
                                    (msg.card.data as any).submitted_action = actionId;
                                    break;
                                  }
                                }
                                if (actionId === 'cancel') {
                                  for (const msg of updated) {
                                    if (msg.type === 'toolCallMessage' && msg.toolCalls) {
                                      let mutated = false;
                                      msg.toolCalls = msg.toolCalls.map((tc) => {
                                        if (!mutated && tc.status === 'calling') {
                                          mutated = true;
                                          return { ...tc, status: 'cancelled' as const };
                                        }
                                        return tc;
                                      });
                                      if (mutated) break;
                                    }
                                  }
                                }
                                addChatMessage(updated);
                                return updated;
                              });
                              sendCardInteraction({
                                card_id: targetCardId,
                                action_id: actionId,
                                payload: {},
                                wait_id: waitId,
                              });
                            }}
                          />
                        </div>
                      )}
                      {message.type === 'toolCallMessage' && message.toolCalls && (
                        <div class="flex flex-col gap-1.5 mb-2">
                          <For each={message.toolCalls}>
                            {(tc) => (
                              <ToolCallBubble
                                toolCall={tc}
                                backgroundColor={props.botMessage?.backgroundColor}
                                textColor={props.botMessage?.textColor}
                                fontSize={props.fontSize}
                              />
                            )}
                          </For>
                        </div>
                      )}
                      {message.type === 'notification' && (message as any).notification && (
                        <NotificationBubble notification={(message as any).notification} />
                      )}
                      {message.type === 'notificationSummary' && (message as any).notifications?.length > 0 && (
                        <NotificationSummaryCard notifications={(message as any).notifications} />
                      )}
                      {message.type === 'compactionDivider' && (
                        <div class="compaction-divider">
                          <span>Compacted</span>
                        </div>
                      )}
                      {message.type === 'userMessage' && loading() && index() === messages().length - 1 && (
                        <LoadingBubble label={compacting() ? 'Compacting conversation…' : undefined} />
                      )}
                      {message.type === 'apiMessage' && message.message === '' && loading() && index() === messages().length - 1 && (
                        <LoadingBubble label={compacting() ? 'Compacting conversation…' : undefined} />
                      )}
                    </>
                  );
                }}
              </For>
            </div>
            {/* Bounded strip for the two WRAPPING prompt rows. Their height is driven by
                prompt text length, so at the 300px minimum window they can exceed what is
                left after the title and composer and clip the composer off the panel.
                Quick actions sit OUTSIDE this cap: that row never wraps (one line, scrolls
                sideways), so its height is already fixed — and being permanently visible is
                the point, so it must not be the thing that scrolls out of view. */}
            <div class="w-full flex flex-col min-h-0 max-h-[25%] overflow-y-auto">
              <Show when={messages().length === 1}>
                <Show when={starterPrompts().length > 0}>
                  <div class="w-full flex flex-row flex-wrap px-5 py-[10px] gap-2">
                    <For each={[...starterPrompts()]}>
                      {(key) => (
                        <StarterPromptBubble
                          prompt={key}
                          onPromptClick={() => promptClick(key)}
                          starterPromptFontSize={botProps.starterPromptFontSize} // Pass it here as a number
                        />
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
              <Show when={messages().length > 2 && followUpPromptsStatus()}>
                <Show when={followUpPrompts().length > 0}>
                  <>
                    <div class="flex items-center gap-1 px-5">
                      <SparklesIcon class="w-4 h-4" />
                      <span class="text-sm text-gray-700">Try these prompts</span>
                    </div>
                    <div class="w-full flex flex-row flex-wrap px-5 py-[10px] gap-2">
                      <For each={[...followUpPrompts()]}>
                        {(prompt, index) => (
                          <FollowUpPromptBubble
                            prompt={prompt}
                            onPromptClick={() => followUpPromptClick(prompt)}
                            starterPromptFontSize={botProps.starterPromptFontSize} // Pass it here as a number
                          />
                        )}
                      </For>
                    </div>
                  </>
                </Show>
              </Show>
            </div>
            <SuggestedActions
              actions={quickActions()}
              disabled={quickActionsDisabled()}
              onActionClick={(payload) => promptClick(payload)}
              theme={props.quickActionsTheme}
            />
            <Show when={previews().length > 0}>
              <div class="w-full flex items-center justify-start gap-2 px-5 pt-2 border-t border-[#eeeeee]">
                <For each={[...previews()]}>{(item) => <>{previewDisplay(item)}</>}</For>
              </div>
            </Show>
            <div
              class={'w-full shrink-0' + (props.textInput?.variant === 'outlined' ? ' px-4 py-2 mt-2' : ' px-5 pt-2 pb-1')}
              style={
                props.textInput?.variant === 'outlined' ? { 'border-top': `1px solid ${props.textInput?.dividerColor ?? '#E9EAEB'}` } : undefined
              }
            >
              {isRecording() ? (
                <>
                  {recordingNotSupported() ? (
                    <div class="w-full flex items-center justify-between p-4 border border-[#eeeeee]">
                      <div class="w-full flex items-center justify-between gap-3">
                        <span class="text-base">To record audio, use modern browsers like Chrome or Firefox that support audio recording.</span>
                        <button
                          class="py-2 px-4 justify-center flex items-center bg-red-500 text-white rounded-md"
                          type="button"
                          onClick={() => onRecordingCancelled()}
                        >
                          Okay
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      class="h-[58px] flex items-center justify-between chatbot-input border border-[#eeeeee]"
                      data-testid="input"
                      style={{
                        margin: 'auto',
                        'background-color': props.textInput?.backgroundColor ?? defaultBackgroundColor,
                        color: props.textInput?.textColor ?? defaultTextColor,
                      }}
                    >
                      <div class="flex items-center gap-3 px-4 py-2">
                        <span>
                          <CircleDotIcon color="red" />
                        </span>
                        <span>{elapsedTime() || '00:00'}</span>
                        {isLoadingRecording() && <span class="ml-1.5">Sending...</span>}
                      </div>
                      <div class="flex items-center">
                        <CancelButton buttonColor={props.textInput?.sendButtonColor} type="button" class="m-0" on:click={onRecordingCancelled}>
                          <span style={{ 'font-family': 'Poppins, sans-serif' }}>Send</span>
                        </CancelButton>
                        <SendButton
                          sendButtonColor={props.textInput?.sendButtonColor}
                          type="button"
                          isDisabled={loading()}
                          class="m-0"
                          on:click={onRecordingStopped}
                        >
                          <span style={{ 'font-family': 'Poppins, sans-serif' }}>Send</span>
                        </SendButton>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <TextInput
                  squareCorners={props.squareCorners}
                  backgroundColor={props.textInput?.backgroundColor}
                  textColor={props.textInput?.textColor}
                  placeholder={isRtl() ? props.textInput?.placeholder_rtl ?? 'اكتب سؤالك' : props.textInput?.placeholder}
                  sendButtonColor={props.textInput?.sendButtonColor}
                  maxChars={props.textInput?.maxChars}
                  maxCharsWarningMessage={props.textInput?.maxCharsWarningMessage}
                  autoFocus={props.textInput?.autoFocus}
                  fontSize={props.fontSize}
                  disabled={getInputDisabled()}
                  inputValue={userInput()}
                  onInputChange={(value) => setUserInput(value)}
                  onSubmit={handleSubmit}
                  uploadsConfig={uploadsConfig()}
                  isFullFileUpload={fullFileUpload()}
                  fullFileUploadAllowedTypes={fullFileUploadAllowedTypes()}
                  setPreviews={setPreviews}
                  onMicrophoneClicked={onMicrophoneClicked}
                  handleFileChange={handleFileChange}
                  sendMessageSound={props.textInput?.sendMessageSound}
                  sendSoundLocation={props.textInput?.sendSoundLocation}
                  variant={props.textInput?.variant}
                  borderColor={props.textInput?.borderColor}
                  focusBorderColor={props.textInput?.focusBorderColor}
                  borderRadius={props.textInput?.borderRadius}
                  inputFontSize={props.textInput?.fontSize}
                  enableInputHistory={true}
                  maxHistorySize={10}
                />
              )}
            </div>
            <Badge
              footer={props.footer}
              badgeBackgroundColor={props.badgeBackgroundColor}
              poweredByTextColor={props.poweredByTextColor}
              botContainer={botContainer}
            />
          </div>
        </div>
      )}
      {sourcePopupOpen() && <Popup isOpen={sourcePopupOpen()} value={sourcePopupSrc()} onClose={() => setSourcePopupOpen(false)} />}

      {disclaimerPopupOpen() && (
        <DisclaimerPopup
          isOpen={disclaimerPopupOpen()}
          onAccept={handleDisclaimerAccept}
          title={props.disclaimer?.title}
          message={props.disclaimer?.message}
          textColor={props.disclaimer?.textColor}
          buttonColor={props.disclaimer?.buttonColor}
          buttonText={props.disclaimer?.buttonText}
          buttonTextColor={props.disclaimer?.buttonTextColor}
          blurredBackgroundColor={props.disclaimer?.blurredBackgroundColor}
          backgroundColor={props.disclaimer?.backgroundColor}
          denyButtonBgColor={props.disclaimer?.denyButtonBgColor}
          denyButtonText={props.disclaimer?.denyButtonText}
          onDeny={props.closeBot}
          isFullPage={props.isFullPage}
        />
      )}

      {openFeedbackDialog() && (
        <FeedbackDialog
          isOpen={openFeedbackDialog()}
          onClose={() => {
            setOpenFeedbackDialog(false);
            handleSubmitFeedback();
          }}
          onSubmit={handleSubmitFeedback}
          feedbackValue={feedback()}
          setFeedbackValue={(value) => setFeedback(value)}
        />
      )}
    </>
  );
};
