/**
 * Shaping a transcript for display and export: attaching detected speakers
 * to transcript segments, and grouping segments into speaker turns.
 */

/** A stretch of audio attributed to one voice, from local speaker detection. */
export interface SpeakerTurn {
  /** Seconds from the start of the recording. */
  start: number;
  end: number;
  /** Zero-based index of the voice; the same index is the same person. */
  speaker: number;
}

// Without speaker labels, a pause this long starts a new paragraph.
const PARAGRAPH_PAUSE_MS = 2_000;
// A block is split once it holds this much audio, so one long monologue
// (or an unlabelled transcript with no pauses) stays readable.
const MAX_BLOCK_MS = 90_000;

/**
 * Give each segment the speaker whose turn overlaps it most. Voices are
 * named "Speaker 1", "Speaker 2"... in the order they first speak. Segments
 * that overlap no turn keep the previous segment's speaker.
 */
export function assignSpeakers<T extends { start: number; end: number }>(
  segments: T[],
  turns: SpeakerTurn[]
): (T & { speaker: string | null })[] {
  const names = new Map<number, string>();
  const nameOf = (voice: number) => {
    if (!names.has(voice)) names.set(voice, `Speaker ${names.size + 1}`);
    return names.get(voice)!;
  };

  let previous: string | null = null;
  return segments.map((segment) => {
    let best: SpeakerTurn | null = null;
    let bestOverlap = 0;
    for (const turn of turns) {
      const overlap = Math.min(segment.end, turn.end) - Math.max(segment.start, turn.start);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = turn;
      }
    }
    const speaker = best ? nameOf(best.speaker) : previous;
    previous = speaker;
    return { ...segment, speaker };
  });
}

export interface TranscriptBlock<T> {
  speaker: string | null;
  beginMs: number;
  segments: T[];
}

/**
 * Group consecutive segments into blocks: one per speaker turn when the
 * transcript has speakers, one per paragraph (split at pauses) when it does
 * not.
 */
export function groupSegments<
  T extends { speaker: string | null; beginMs: number; endMs: number },
>(segments: T[]): TranscriptBlock<T>[] {
  const blocks: TranscriptBlock<T>[] = [];
  let previous: T | null = null;

  for (const segment of segments) {
    const block = blocks[blocks.length - 1];
    const speakerChanged = previous !== null && segment.speaker !== previous.speaker;
    const pause = previous !== null ? segment.beginMs - previous.endMs : 0;
    const paragraphBreak = segment.speaker === null && pause >= PARAGRAPH_PAUSE_MS;
    const tooLong = block !== undefined && segment.beginMs - block.beginMs >= MAX_BLOCK_MS;

    if (!block || speakerChanged || paragraphBreak || tooLong) {
      blocks.push({ speaker: segment.speaker, beginMs: segment.beginMs, segments: [segment] });
    } else {
      block.segments.push(segment);
    }
    previous = segment;
  }
  return blocks;
}
