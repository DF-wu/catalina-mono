import type { AdapterPlatform } from "@stanley2058/lilac-event-bus";

export type SurfacePlatform = Exclude<AdapterPlatform, "unknown"> | "unknown";

/**
 * Every platform a `SessionRef`/`MsgRef` can address. This is the single
 * runtime source of truth for decoding persisted platform strings back into
 * those discriminated unions; keep it in sync with `SessionRef`/`MsgRef`.
 */
export const SURFACE_REF_PLATFORMS = ["discord", "github", "telegram", "native"] as const;

export type SurfaceRefPlatform = (typeof SURFACE_REF_PLATFORMS)[number];

export function isSurfaceRefPlatform(x: AdapterPlatform): x is SurfaceRefPlatform {
  return SURFACE_REF_PLATFORMS.some((platform) => platform === x);
}

/**
 * Surfaces that can act as an authenticated principal for Level-2 tool
 * authority. A request from one of these carries a real, attributable actor.
 *
 * Currently every referenceable surface is also a principal surface, so this
 * reuses `SurfaceRefPlatform` instead of repeating the literal list.
 */
export type SurfacePrincipalPlatform = SurfaceRefPlatform;

export type DiscordSessionRef = {
  platform: "discord";
  channelId: string;
  guildId?: string;
  parentChannelId?: string;
};

/** channelId: "OWNER/REPO#<number>" (issue or PR) */
export type GithubSessionRef = {
  platform: "github";
  channelId: string;
};

/**
 * Telegram session:
 * - channelId: "<chat_id>" for private chats, groups and channels,
 *   "<chat_id>:<message_thread_id>" for forum topics.
 *
 * Use the helpers in `telegram/telegram-ids.ts` to build and parse this id
 * rather than doing string surgery at call sites.
 */
export type TelegramSessionRef = {
  platform: "telegram";
  channelId: string;
};

export type DiscordMsgRef = {
  platform: "discord";
  channelId: string;
  messageId: string;
};

/** messageId: either issue/pr number (for PR description trigger) or an issue_comment id. */
export type GithubMsgRef = {
  platform: "github";
  channelId: string;
  messageId: string;
};

/**
 * Telegram message reference:
 * - channelId: the session id (see `TelegramSessionRef`).
 * - messageId: Telegram `message_id`, stringified.
 */
export type TelegramMsgRef = {
  platform: "telegram";
  channelId: string;
  messageId: string;
};

export type NativeSessionRef = {
  platform: "native";
  channelId: string;
};

export type NativeMsgRef = {
  platform: "native";
  channelId: string;
  messageId: string;
};

export type SessionRef =
  | DiscordSessionRef
  | GithubSessionRef
  | TelegramSessionRef
  | NativeSessionRef;
export type MsgRef = DiscordMsgRef | GithubMsgRef | TelegramMsgRef | NativeMsgRef;

export type RegisteredSurfacePlatform = SessionRef["platform"];

export type SurfacePrincipal = {
  readonly platform: RegisteredSurfacePlatform;
  readonly userId: string;
};

export type SessionRefFor<P extends RegisteredSurfacePlatform> = Extract<
  SessionRef,
  { platform: P }
>;

export type MsgRefFor<P extends RegisteredSurfacePlatform> = Extract<MsgRef, { platform: P }>;

export type AuthenticatedSurfaceOriginFor<P extends RegisteredSurfacePlatform> = {
  [Platform in P]: {
    readonly platform: Platform;
    readonly userId: string;
    readonly sessionRef: SessionRefFor<Platform>;
    readonly messageRef?: MsgRefFor<Platform>;
  };
}[P];

export type AuthenticatedSurfaceOrigin = AuthenticatedSurfaceOriginFor<RegisteredSurfacePlatform>;

type SurfacePlatformSetsEqual = [SessionRef["platform"]] extends [MsgRef["platform"]]
  ? [MsgRef["platform"]] extends [SessionRef["platform"]]
    ? true
    : false
  : false;
type AssertSurfacePlatformSetsEqual<T extends true> = T;
export type SurfaceRefPlatformSetsExactlyEqual =
  AssertSurfacePlatformSetsEqual<SurfacePlatformSetsEqual>;

export type SurfaceSelf = {
  platform: SurfacePlatform;
  userId: string;
  userName: string;
};

export type SurfaceSession = {
  updatedAt?: number;
  ref: SessionRef;
  title?: string;
  kind: "channel" | "thread" | "dm";
};

export type SurfaceMessage = {
  replyTo?: MsgRef;
  ref: MsgRef;
  session: SessionRef;
  userId: string;
  userName?: string;
  text: string;
  ts: number;
  editedTs?: number;
  deleted?: boolean;
  raw?: unknown;
  attachments?: readonly { url: string; filename?: string; mimeType?: string; size?: number }[];
};

export type SurfaceReactionUser = {
  userId: string;
  userName?: string;
};

export type SurfaceReactionDetail = {
  emoji: string;
  count: number;
  users: SurfaceReactionUser[];
};

export type SurfaceSessionParticipantActivity = {
  type: string;
  name?: string;
  state?: string;
  details?: string;
  url?: string;
  emoji?: string;
};

export type SurfaceSessionParticipant = {
  userId: string;
  userName?: string;
  displayName?: string;
  status?: string;
  activities?: SurfaceSessionParticipantActivity[];
};

export type SurfaceSessionParticipantsResult = {
  source: "thread_members" | "guild_members";
  participants: SurfaceSessionParticipant[];
};

export type SurfaceReactionSummary = {
  emoji: string;
  count: number;
};

export type LimitOpts = {
  limit?: number;
  /** One-based. */
  page?: number;
  /** For Discord this is a message id; behavior is adapter-specific. */
  beforeMessageId?: string;
  /** For Discord this is a message id; behavior is adapter-specific. */
  afterMessageId?: string;
};

export type SurfaceAttachment = {
  kind: "image" | "file";
  mimeType: string;
  filename: string;
  bytes: Uint8Array;
};

export type SurfaceAction = {
  actionId: string;
  label: string;
  style: "primary" | "success" | "danger" | "secondary";
};

export type ContentOpts = {
  text?: string;
  format?: "markdown" | "plain";
  accentColor?: number;
  /** Discord text style for sends without actions. Defaults to embed. */
  style?: "embed" | "plain";
  attachments?: SurfaceAttachment[];
  actions?: SurfaceAction[];
};

export type SendOpts = {
  replyTo?: MsgRef;
  suppressRun?: boolean;
  /** Notify the author of replyTo. Shared action cards otherwise remain quiet. */
  notifyReply?: boolean;
  /** Disable all Discord notifications (mentions + reply ping). */
  silent?: boolean;
  /**
   * Names a card with buttons, or another message that must not come twice. Another send with the same key returns the
   * first message, as it is, for as long as the surface remembers it: some minutes on Discord. Other surfaces ignore
   * the key.
   */
  cardKey?: string;
  /**
   * When the surface can first have got the key, by the clock of Core. Without it, this is the first send. The surface
   * fails the send, also one of its own retries, as soon as it may have forgotten the key.
   */
  cardKeySince?: number;
  /** Recheck before posting a relay failure notice after a channel lookup. */
  mayStillWrite?: () => boolean;
};
