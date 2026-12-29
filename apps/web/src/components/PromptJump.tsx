import { List } from "lucide-react";
import { useMemo, useState } from "react";
import { beforeLoadedPrompts, promptPage, type PromptCursor } from "../prompt-page";
import { useRailOutline, useRailPreviews, type TimelineRailProps } from "./TimelineRail";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";

type PromptJumpProps = Pick<
  TimelineRailProps,
  "source" | "threadId" | "store" | "visibleRange" | "onSelect"
>;

export function PromptJump(props: PromptJumpProps) {
  const { source, threadId, store } = props;
  const outline = useRailOutline(source, threadId, store, "turns");
  const [position, setPosition] = useState<number>();
  if (!outline.items.length) return null;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) setPosition(props.visibleRange()?.last);
      }}
    >
      <DialogTrigger
        aria-label="Jump to prompt"
        render={<Button variant="ghost" size="icon" className="size-(--ui-control-touch)" />}
      >
        <List className="size-5" />
      </DialogTrigger>
      <DialogContent
        className="top-auto bottom-0 flex max-h-[80dvh] max-w-full translate-y-0 flex-col gap-2 rounded-b-none pb-[max(1rem,env(safe-area-inset-bottom))] [&>button]:size-(--ui-control-touch)"
        onTouchMove={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DialogTitle className="shrink-0 px-2">Jump to prompt</DialogTitle>
        <PromptList {...props} outline={outline} position={position} />
      </DialogContent>
    </Dialog>
  );
}

function PromptList({
  source,
  threadId,
  store,
  onSelect,
  outline,
  position,
}: PromptJumpProps & { outline: ReturnType<typeof useRailOutline>; position?: number }) {
  const { items, generation, hasEarlier, loadEarlier, loadingEarlier } = outline;
  const [cursor, setCursor] = useState<PromptCursor>();
  const { page, earlier, newer } = useMemo(
    () => promptPage(items, cursor ?? position),
    [items, cursor, position],
  );
  const preview = useRailPreviews(source, threadId, store, generation, page, 0);
  const showEarlier = async () => {
    if (earlier) return setCursor(earlier);
    const result = await loadEarlier();
    const previous = result.data?.pages.at(-1)?.positions.at(-1);
    if (result.isError || previous === undefined) return;
    setCursor(beforeLoadedPrompts(previous, page, cursor));
  };
  return (
    <>
      <div key={page[0]?.key} className="min-h-0 overflow-y-auto overscroll-contain">
        {page.map(({ position }) => {
          const turn = preview(position);
          return (
            <DialogClose
              key={position}
              onClick={() => onSelect(position)}
              render={
                <Button
                  variant="ghost"
                  className="h-auto min-h-(--ui-control-touch) w-full justify-start py-2 text-left whitespace-normal"
                />
              }
            >
              <span className="line-clamp-2 wrap-anywhere">
                {turn?.user ?? turn?.reply ?? (turn ? "Empty turn" : `Turn ${position + 1}`)}
              </span>
            </DialogClose>
          );
        })}
      </div>
      {earlier !== undefined || hasEarlier || newer !== undefined ? (
        <div className="flex shrink-0 gap-2">
          <Button
            variant="secondary"
            className="min-h-(--ui-control-touch) flex-1"
            disabled={loadingEarlier || (earlier === undefined && !hasEarlier)}
            onClick={showEarlier}
          >
            Earlier
          </Button>
          <Button
            variant="secondary"
            className="min-h-(--ui-control-touch) flex-1"
            disabled={loadingEarlier || newer === undefined}
            onClick={() => setCursor(newer)}
          >
            Newer
          </Button>
        </div>
      ) : null}
    </>
  );
}
