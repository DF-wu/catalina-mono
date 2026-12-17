import { Result } from "better-result";

const invalidRate = "The speech service returned an invalid or conflicting PCM sample rate.";
const unsupportedPcm = "Use mono, signed 16-bit little-endian PCM audio for speech.";

export function pcmSampleRate(headers: Headers): Result<number, string> {
  const [type, ...parameters] = (headers.get("Content-Type") ?? "").toLowerCase().split(";");
  const mime = type?.trim();
  if (mime && !["application/octet-stream", "audio/pcm", "audio/l16"].includes(mime))
    return Result.err("The speech service did not return PCM audio.");

  const rates = [
    headers.get("X-Sample-Rate"),
    headers.get("X-Audio-Sample-Rate"),
    headers.get("X-MOSS-Sample-Rate"),
  ];
  const channels = [headers.get("X-Audio-Channels"), headers.get("X-MOSS-Channels")];
  const endianness: string[] = [];
  for (const parameter of parameters) {
    const separator = parameter.indexOf("=");
    const key = (separator < 0 ? parameter : parameter.slice(0, separator)).trim();
    const value = parameter
      .slice(separator + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (key === "rate" || key === "sample_rate") rates.push(value);
    if (key === "channels") channels.push(value);
    if (key === "endianness" || key === "endian") endianness.push(value);
    if ((key === "bits" || key === "bits_per_sample") && value !== "16")
      return Result.err(unsupportedPcm);
  }
  if (channels.some((value) => value !== null && value !== "1")) return Result.err(unsupportedPcm);
  if (endianness.some((value) => !["little-endian", "little", "le"].includes(value)))
    return Result.err(unsupportedPcm);
  // Standard L16 uses network byte order. Some speech providers explicitly override it.
  if (mime === "audio/l16" && !endianness.length) return Result.err(unsupportedPcm);

  let sampleRate: number | undefined;
  for (const value of rates) {
    if (value === null) continue;
    const rate = Number(value);
    if (!/^\d+$/.test(value) || rate < 8_000 || rate > 96_000) return Result.err(invalidRate);
    if (sampleRate !== undefined && rate !== sampleRate) return Result.err(invalidRate);
    sampleRate = rate;
  }
  if (mime === "audio/l16" && sampleRate === undefined) return Result.err(invalidRate);
  return Result.ok(sampleRate ?? 24_000);
}
