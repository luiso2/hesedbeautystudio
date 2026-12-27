import { resolveSecret } from "./whatsapp-outbox.js";
import { sendTypingIndicator } from "./whatsapp-interactive.js";

export const VOICE_FALLBACK_TEXT = "No alcancé a escuchar bien. ¿Me repites la nota o me escribes por aquí?";

export function voiceClarification(lang, previous) {
  const first = lang === "en" ? "I couldn't hear that clearly. Could you repeat it or type it here?" : VOICE_FALLBACK_TEXT;
  if (previous !== first) return first;
  return lang === "en" ? "Could you type a few words about what you need?" : "¿Me escribes en pocas palabras qué necesitas?";
}

const MAX_BYTES = 16 * 1024 * 1024;
const CDN_SUFFIXES = [".fbsbx.com", ".fbcdn.net", ".whatsapp.net", ".facebook.com"];
const AUDIO_TYPES = new Set(["audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "audio/wav", "audio/webm"]);

class VoiceError extends Error {}

export function isAllowedMediaUrl(value) {
  // Check the raw authority before URL normalizes Unicode dots, IDNs and escapes.
  if (typeof value !== "string" || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      url.hostname.split(".").every((label) =>
        !label.startsWith("xn--") && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
      CDN_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

function hasAudioType(value) {
  if (value == null) return false;
  if (typeof value !== "string") throw new VoiceError("unsupported_type");
  const type = value.split(";")[0].trim().toLowerCase();
  if (!type || type === "application/octet-stream") return false;
  if (!AUDIO_TYPES.has(type)) throw new VoiceError("unsupported_type");
  return true;
}

async function readAudio(response, declaredAudio) {
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    if (!hasAudioType(response.headers.get("content-type")) && !declaredAudio) {
      throw new VoiceError("unsupported_type");
    }
    if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new VoiceError("too_large");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new VoiceError("too_large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new VoiceError("empty_audio");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function downloadWhatsAppAudio(env, audio, send = fetch) {
  if (typeof audio?.id !== "string" || !/^\d{1,32}$/.test(audio.id)) throw new VoiceError("invalid_id");
  const messageAudio = hasAudioType(audio.mime_type);
  const token = await resolveSecret(env.WHATSAPP_ACCESS_TOKEN);
  if (!token) throw new VoiceError("missing_token");
  const get = (url) => send(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "curl/7.64.1" },
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });

  const metadata = await get(`https://graph.facebook.com/v22.0/${audio.id}`);
  if (!metadata.ok) throw new VoiceError("metadata_failed");
  const media = await metadata.json();
  if (typeof media?.url !== "string" || !isAllowedMediaUrl(media.url)) throw new VoiceError("invalid_url");
  if (Number(media.file_size) > MAX_BYTES) throw new VoiceError("too_large");
  const graphAudio = hasAudioType(media.mime_type);

  const response = await get(media.url);
  if (!response.ok || !response.body) throw new VoiceError("download_failed");
  return readAudio(response, graphAudio || messageAudio);
}

function encodeAudio(bytes) {
  // Only the final chunk may have base64 padding.
  const chunkSize = 3 * 8192;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize))));
  }
  return parts.join("");
}

export async function transcribeAudio(env, bytes) {
  if (!env.AI?.run) throw new VoiceError("missing_ai");
  let result;
  try {
    result = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: encodeAudio(bytes) });
  } catch {
    try {
      // Preallocate to avoid growing and copying a large array on the Worker.
      const numbers = new Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) numbers[i] = bytes[i];
      result = await env.AI.run("@cf/openai/whisper", { audio: numbers });
    } catch {
      throw new VoiceError("transcription_failed");
    }
  }
  const text = typeof result?.text === "string" ? result.text.trim().replace(/\s+/g, " ").slice(0, 2000).trimEnd() : "";
  if (!text) throw new VoiceError("empty_transcript");
  const words = text.toLowerCase().match(/[\p{L}\d]+/gu) || [];
  if ((!/\d/.test(text) && words.join("").length < 2) ||
      words.every(w => /^(?:u+h+|u+m+|e+h+|a+h+|m+|h+m+|huh|audio|inaudible|unclear|incomprensible|inintelligible|unintelligible|ininteligible|silencio|silence|music|música|ruido|noise)$/.test(w))) {
    throw new VoiceError("unclear_transcript");
  }
  return text;
}

export async function resolveVoiceNoteText(env, message, send = fetch) {
  await sendTypingIndicator(env, message.id, send);
  try {
    const bytes = await downloadWhatsAppAudio(env, message.audio, send);
    return await transcribeAudio(env, bytes);
  } catch (error) {
    const reason = error instanceof VoiceError ? error.message : "media_failed";
    console.error(JSON.stringify({ event: "wa_voice_failed", reason }));
    return null;
  }
}
