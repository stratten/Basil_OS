/**
 * Turns the text of a job's log into the lines to draw, one entry per line.
 *
 * A bare carriage return is how a progress bar redraws itself on one line, so a line keeps only what follows its last carriage return, as a terminal would show it. Windows line endings count as one break. The final line break does not start an empty line. When the log is only its end (`truncated`), its first line was cut part way through, so it is left out rather than drawn as a line that begins in the middle; a single line is kept, because dropping it would leave nothing to show.
 */
export function splitJobOutputLines(text: string, truncated: boolean): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map(line => {
    const parts = line.split('\r');
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      if (parts[index] !== '') return parts[index];
    }
    return '';
  });
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (truncated && lines.length > 1) lines.shift();
  return lines;
}
