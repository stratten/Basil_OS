import { Chevron } from '../icons/Chevron';

/** The disclosure form of the shared chevron: down while open, right while closed. */
export default function ExecutionDisclosureChevron({
  expanded,
  color = 'var(--text-tertiary)',
}: {
  expanded: boolean;
  color?: string;
}) {
  return <Chevron direction={expanded ? 'down' : 'right'} color={color} />;
}
