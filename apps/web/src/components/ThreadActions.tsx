import { useSyncExternalStore } from "react";
import { Check, Ellipsis, Undo2, X, type LucideIcon } from "lucide-react";
import { IconButton } from "./ui";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";
import type { ThreadDisplayState } from "./ThreadSelect";

export type ThreadAction = {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
  destructive?: boolean;
  separator?: boolean;
};

let noHover: MediaQueryList | undefined;
function touchQuery() {
  return (noHover ??= window.matchMedia("(hover: none)"));
}
function subscribe(listener: () => void) {
  const media = touchQuery();
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const isTouch = () => touchQuery().matches;

export function useTouchActions() {
  return useSyncExternalStore(subscribe, isTouch, () => false);
}

type ThreadActionOptions = {
  title: string;
  state: ThreadDisplayState;
  settled?: boolean;
  onSettle?: () => void;
  settleDisabled?: boolean;
  onDiscard?: () => void;
  discardDisabled?: boolean;
  pin?: ThreadAction;
  other?: ThreadAction[];
};

export function threadActions(
  {
    title,
    state,
    settled,
    onSettle,
    settleDisabled,
    onDiscard,
    discardDisabled,
    pin,
    other = [],
  }: ThreadActionOptions,
  touch: boolean,
) {
  const settle = onSettle && {
    label: settled ? "Unsettle" : "Settle",
    icon: settled ? Undo2 : Check,
    onClick: onSettle,
    disabled: settleDisabled || (touch && !settled && (state === "working" || state === "waiting")),
  };
  const menu: ThreadAction[] = [];
  if (pin) menu.push(pin);
  if (settle) menu.push(settle);
  menu.push(...other);
  const discard = onDiscard && {
    label: "Discard draft",
    icon: X,
    onClick: onDiscard,
    disabled: discardDisabled,
    destructive: true,
  };
  if (touch) {
    const actions = discard ? [...menu, discard] : menu;
    return {
      menu,
      actions: actions.length ? <ThreadActionSheet title={title} actions={actions} /> : undefined,
    };
  }
  if (!settle && !discard) return { menu, actions: undefined };
  const actions = (
    <>
      {discard ? (
        <IconButton
          label={`Discard draft for ${title || "conversation"}`}
          tooltip={discard.label}
          disabled={discard.disabled}
          onClick={discard.onClick}
        >
          <X />
        </IconButton>
      ) : null}
      {settle ? (
        <IconButton
          className="thread-settle-button rounded-xl"
          label={`${settle.label} ${title || "conversation"}`}
          tooltip={settle.label}
          disabled={settle.disabled}
          onClick={settle.onClick}
        >
          <settle.icon className="size-[var(--ui-icon-size)]" />
        </IconButton>
      ) : null}
    </>
  );
  return { menu, actions };
}

function ThreadActionSheet({ title, actions }: { title: string; actions: ThreadAction[] }) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="size-(--ui-control-touch) text-muted-foreground"
          />
        }
        aria-label={`Actions for ${title || "Untitled"}`}
      >
        <Ellipsis />
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="top-auto bottom-0 max-h-[90dvh] max-w-full translate-y-0 gap-0 overflow-y-auto overscroll-contain rounded-b-none pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <DialogTitle className="line-clamp-3 px-2 py-3 leading-snug wrap-anywhere">
          {title || "Untitled"}
        </DialogTitle>
        {actions.map(({ label, icon: Icon, onClick, disabled, destructive }) => (
          <DialogClose
            key={label}
            disabled={disabled}
            onClick={onClick}
            render={
              <Button
                variant="ghost"
                className={`min-h-(--ui-control-touch) justify-start gap-3 ${destructive ? "text-destructive" : ""}`}
              />
            }
          >
            <Icon />
            {label}
          </DialogClose>
        ))}
        <DialogClose
          render={<Button variant="secondary" className="mt-2 min-h-(--ui-control-touch)" />}
        >
          Cancel
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
