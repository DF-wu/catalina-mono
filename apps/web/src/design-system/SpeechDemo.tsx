import type { DisplayMessage } from "@stanley2058/lilac-client-protocol";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import tone from "../assets/design-system/tone.wav";
import { ReadAloudProvider } from "../components/ReadAloud";
import { SpeechSettings } from "../components/SpeechSettings";
import { Message } from "../components/Timeline";
import { Button } from "../components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible";
import { createPreferences } from "../preferences";
import { noop } from "./shared";

const message: DisplayMessage = {
  id: "gallery-read-aloud",
  role: "assistant",
  parts: [{ type: "text", text: "Take the riverside path for the quietest walk." }],
};

function pcmSampleResponse() {
  const sampleRate = 24_000;
  const sampleCount = sampleRate / 2;
  const samples = new DataView(new ArrayBuffer(sampleCount * 2));
  for (let index = 0; index < sampleCount; index++) {
    const wave = Math.sin((index / sampleRate) * 440 * 2 * Math.PI);
    const envelope = Math.sin((index / sampleCount) * Math.PI);
    samples.setInt16(index * 2, wave * envelope * 4_096, true);
  }
  return new Response(samples, { headers: { "Content-Type": "audio/pcm" } });
}

async function fetchSample(_url: string, { body, signal }: RequestInit) {
  if (typeof body === "string" && JSON.parse(body).response_format === "pcm")
    return pcmSampleResponse();
  return fetch(tone, { signal });
}

export function SpeechDemo() {
  const [preferences] = useState(() => {
    const preferences = createPreferences({
      installationId: "design-system",
      principalId: "speech-preview",
    });
    preferences.setState(({ speech }) => ({
      speech: { ...speech, endpoint: "https://tts.example.com/v1", model: "sample", format: "wav" },
    }));
    return preferences;
  });

  return (
    <ReadAloudProvider
      preferences={preferences}
      threadId="gallery-read-aloud"
      foreground
      fetchSpeech={fetchSample}
    >
      <div className="ds-conversation py-3">
        <Message
          message={message}
          canEdit={false}
          resourceUrl={(id) => id}
          onAction={noop}
          onReaction={noop}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        Read aloud plays a sample tone in this preview.
      </p>
      <Collapsible>
        <CollapsibleTrigger render={<Button variant="ghost" />}>
          <ChevronRight />
          Text-to-speech setup
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SpeechSettings preferences={preferences} />
        </CollapsibleContent>
      </Collapsible>
    </ReadAloudProvider>
  );
}
