// Matching a harness's answer string back to the options it offered. Shared by the sources
// that build `ask` blocks (docs/transcript-formats.md has each harness's answer format).

export interface AnswerMatch {
  /** Indexes into the labels, in the order they appear in the answer. */
  chosen: number[];
  /** What is left once the labels are taken out: text the human typed. */
  other?: string;
}

/**
 * Splits an answer into option labels and typed text. Claude Code joins a multi-select answer,
 * and a label plus typed text, with ", " and does not escape it. So the answer is cut at ", ",
 * and runs of pieces are matched to labels longest first, which keeps a label that itself
 * contains ", " whole. Pieces that match no label are the typed text, rejoined with ", ".
 */
export function matchAnswer(answer: string, labels: readonly string[]): AnswerMatch {
  const exact = labels.indexOf(answer);
  if (exact >= 0) return { chosen: [exact] };
  const pieces = answer.split(', ');
  const chosen: number[] = [];
  const rest: string[] = [];
  let i = 0;
  while (i < pieces.length) {
    let taken = 0;
    for (let end = pieces.length; end > i; end -= 1) {
      const at = labels.indexOf(pieces.slice(i, end).join(', '));
      if (at >= 0 && !chosen.includes(at)) {
        chosen.push(at);
        taken = end - i;
        break;
      }
    }
    if (taken === 0) {
      rest.push(pieces[i] as string);
      taken = 1;
    }
    i += taken;
  }
  const other = rest.join(', ').trim();
  return other ? { chosen, other } : { chosen };
}

/**
 * Splits Kiro's answer form, `Title [Sub, Sub]`, into the title and the sub-option part. The
 * title alone comes back when there are no brackets.
 */
export function splitSubOptions(answer: string): { title: string; subs?: string } {
  const m = /^(.*\S)\s*\[(.*)\]$/su.exec(answer);
  if (m === null) return { title: answer };
  return { title: m[1] as string, subs: m[2] as string };
}
