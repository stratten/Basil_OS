import type { GraphViewNode } from '../pensieveApi';
import { entityNeedsAnswer, isFinishedWorkState, isPausedAgentTask, isRunningAgentTask, taskAwaitsUser } from '../constellation/constellationNodeModel';
import { stateFieldsOf } from './ItemMarks';

/** Text tags for what the map shows with a ring or a core: the task is running, the item has an open decision for you, or the task is waiting on you. An unfinished item past its due date is also tagged Overdue, and an agent task with an update not yet viewed is tagged Unread. Nothing for a calm item. */
export default function ItemStateTags({ node }: { node: GraphViewNode }) {
  const fields = stateFieldsOf(node);
  const running = isRunningAgentTask(fields);
  const paused = isPausedAgentTask(fields);
  const awaitsUser = taskAwaitsUser(fields);
  const needsYou = !awaitsUser && !fields.pendingAgentAction && entityNeedsAnswer(fields);
  const overdue = Boolean(node.is_overdue) && !isFinishedWorkState(node.work_state);
  const unread = Boolean(node.unread);
  if (!running && !paused && !awaitsUser && !needsYou && !overdue && !unread) return null;
  return (
    <span className="pensieve-node-tags">
      {running && <span className="pensieve-state-tag pensieve-state-tag--running" title="An agent is working on this task now">Running</span>}
      {paused && <span className="pensieve-state-tag pensieve-state-tag--paused" title="This agent task was paused and is not working right now">Paused</span>}
      {needsYou && <span className="pensieve-state-tag pensieve-state-tag--needs-you" title="This item has a question or decision waiting for you">Needs you</span>}
      {awaitsUser && <span className="pensieve-state-tag pensieve-state-tag--needs-you" title="This agent task needs your approval or answer before it can continue">Task waiting on you</span>}
      {overdue && <span className="pensieve-state-tag pensieve-state-tag--overdue" title="This item is past its due date">Overdue</span>}
      {unread && <span className="pensieve-state-tag pensieve-state-tag--unread" title="This agent task has an update you have not viewed yet">Unread</span>}
    </span>
  );
}
