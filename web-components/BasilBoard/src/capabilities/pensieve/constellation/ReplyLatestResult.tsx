import { useEntityDetails } from '../useEntityDetails';
import InspectorLatestResult from './InspectorLatestResult';

interface ReplyLatestResultProps {
  entityId: string;
  /** Opens the task window, where the whole result is. Omitted when the host cannot open tasks. */
  onOpenTask?: () => void;
}

/** The latest result of the agent task an item belongs to, folded to a few lines with Show more, for a place that asks the user to reply without showing what they are replying to. Shows nothing while loading, and nothing when the item has no result. */
export default function ReplyLatestResult({ entityId, onOpenTask }: ReplyLatestResultProps) {
  const { details } = useEntityDetails(entityId);
  if (!details?.latest_result) return null;
  return <InspectorLatestResult result={details.latest_result} onOpenTask={onOpenTask} />;
}
