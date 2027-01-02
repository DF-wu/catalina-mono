import { useOpenThreadSchedules } from "../schedules";
import { copySessionId } from "./CopySessionIdMenuItem";
import { copyReferenceLink } from "./ConversationReference";
import { Fragment, memo, useCallback, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useStore } from "zustand";
import { useQuery } from "@tanstack/react-query";
import { composerDraftOptions, draftedThreadsOptions } from "../queries";
import type { Draft } from "./Chat";
import {
  CalendarClock,
  Archive,
  ArchiveRestore,
  Pencil,
  Trash2,
  Copy,
  Link2,
  Pin,
  PinOff,
  RefreshCw,
} from "lucide-react";
import type { NativeThread, NativeUser, SidebarSection } from "@stanley2058/lilac-client-protocol";
import { useWorkspace } from "../workspace-context";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { threadActions, useTouchActions, type ThreadAction } from "./ThreadActions";
import { ThreadCard, ThreadSelect, threadDisplayState } from "./ThreadSelect";

const noSavedDrafts = new Set<string>();

function hasUnsentDraft(draft: Draft) {
  return !!(
    draft.text.trim() ||
    draft.attachments.length ||
    draft.skillIds.length ||
    draft.commandId
  );
}

export const SidebarThread = memo(function SidebarThread({
  id,
  thread,
  viewer,
  modelLabel,
  external,
  onSelect,
  onRename,
  onRegenerateTitle,
  onArchive,
  onDelete,
  onDiscardDraft,
  section,
  onSettle,
  onPin,
  settleDisabled,
}: {
  section?: SidebarSection;
  onSettle?: (id: string, section: SidebarSection) => void;
  onPin?: (id: string, section: SidebarSection) => void;
  settleDisabled?: boolean;
  id: string;
  thread?: NativeThread;
  viewer: NativeUser;
  modelLabel?: string;
  external?: boolean;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRegenerateTitle: (id: string) => void;
  onArchive: (id: string, archived: boolean) => void;
  onDelete: (id: string) => void;
  onDiscardDraft: (id: string) => void;
}) {
  const selected = useLocation({
    select: (location) =>
      !external &&
      (location.pathname === `/threads/${id}` ||
        (location.pathname === "/" && location.state.draftThreadId === id)),
  });
  const settle = () => onSettle?.(id, section ?? "active");
  const pin = () => onPin?.(id, section ?? "active");
  const { drafts, scope, draftCache } = useWorkspace();
  // Only an open or edited conversation has its draft loaded; the rest share one saved-draft list.
  const { data: liveReplyDraft } = useQuery({
    ...composerDraftOptions(scope, id, draftCache),
    enabled: false,
    select: hasUnsentDraft,
  });
  const { data: savedReplyDraft } = useQuery({
    ...draftedThreadsOptions(scope, draftCache),
    enabled: !!thread,
    placeholderData: noSavedDrafts,
    select: useCallback((ids: ReadonlySet<string>) => ids.has(id), [id]),
  });
  const hasReplyDraft = liveReplyDraft ?? savedReplyDraft ?? false;
  const draft = useStore(drafts, (state) =>
    thread ? undefined : state.summaries.find((item) => item.id === id),
  );
  const title = thread?.title ?? draft?.title ?? "";
  const editable = thread?.capabilities.edit ?? draft?.editable ?? false;
  const touch = useTouchActions();
  const showDiscard = !selected && (thread ? hasReplyDraft : !!draft);
  const openSchedules = useOpenThreadSchedules();
  const other: ThreadAction[] = [];
  if (editable) other.push({ label: "Rename", icon: Pencil, onClick: () => onRename(id, title) });
  if (thread && editable)
    other.push({
      label: "Regenerate title",
      icon: RefreshCw,
      onClick: () => onRegenerateTitle(id),
    });
  if (thread?.hasActiveSchedule)
    other.push({ label: "Schedules", icon: CalendarClock, onClick: () => openSchedules(id) });
  if (thread)
    other.push(
      {
        label: "Copy link",
        icon: Link2,
        separator: true,
        onClick: () => copyReferenceLink({ surface: "native", sessionId: id }),
      },
      { label: "Copy session ID", icon: Copy, onClick: () => copySessionId(id) },
    );
  if (thread && editable)
    other.push({
      label: thread.archived ? "Unarchive" : "Archive",
      icon: thread.archived ? ArchiveRestore : Archive,
      separator: true,
      onClick: () => onArchive(id, !thread.archived),
    });
  if (editable)
    other.push({
      label: "Delete",
      icon: Trash2,
      destructive: true,
      separator: !thread,
      onClick: () => onDelete(id),
    });
  const { actions, menu } = threadActions(
    {
      title,
      state: thread ? threadDisplayState(thread) : "idle",
      settled: section === "settled",
      onSettle: thread && !thread.archived && onSettle ? settle : undefined,
      settleDisabled,
      onDiscard: showDiscard ? () => onDiscardDraft(id) : undefined,
      discardDisabled: !thread && !draft?.editable,
      pin:
        thread && !thread.archived && onPin
          ? {
              label: section === "pinned" ? "Unpin" : "Pin",
              icon: section === "pinned" ? PinOff : Pin,
              onClick: pin,
              disabled: settleDisabled,
            }
          : undefined,
      other,
    },
    touch,
  );
  const [now] = useState(Date.now);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        className="thread-row-card block py-0.5"
        onTouchStart={(event) => event.preventBaseUIHandler()}
        onContextMenu={(event) => {
          if (
            event.nativeEvent instanceof PointerEvent &&
            event.nativeEvent.pointerType === "touch"
          )
            event.preventBaseUIHandler();
        }}
      >
        {thread ? (
          <ThreadSelect
            thread={thread}
            draft={hasReplyDraft ? "reply" : undefined}
            viewer={viewer}
            modelLabel={modelLabel}
            selected={selected}
            pinned={section === "pinned"}
            settled={section === "settled"}
            actions={actions}
            onSelect={() => onSelect(id)}
          />
        ) : (
          <ThreadCard
            shortcutId={id}
            title={title}
            starterName={viewer.displayName}
            showStarter={false}
            draft="new"
            starterAvatarUrl={viewer.avatarUrl}
            state="idle"
            updatedAt={now}
            now={now}
            selected={selected}
            pinned={section === "pinned"}
            settled={section === "settled"}
            actions={actions}
            onSelect={() => onSelect(id)}
          />
        )}
      </ContextMenuTrigger>
      {menu.length ? (
        <ContextMenuContent>
          {menu.map(({ label, icon: Icon, disabled, onClick, destructive, separator }) => (
            <Fragment key={label}>
              {separator ? <ContextMenuSeparator /> : null}
              <ContextMenuItem
                disabled={disabled}
                onClick={onClick}
                variant={destructive ? "destructive" : "default"}
              >
                <Icon />
                {label}
              </ContextMenuItem>
            </Fragment>
          ))}
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
});
