import type { OtherSideSearchStatus } from './useOtherSideSearch';
import { AgentTaskRow } from './AgentTaskRow';
import type { AgentTaskRowProps } from './AgentTaskRow';
import { WarningIcon } from './SidebarIcons';

interface Props {
  /** Which list the sidebar is not showing, so the offer and the heading name it: "archived" while Tasks is shown, "tasks" while Archived is shown. */
  otherSide: 'archived' | 'tasks';
  status: OtherSideSearchStatus;
  /** True once the shown list has finished searching for the current query, which is when the offer appears. */
  offerVisible: boolean;
  /** Rows for the other side's matches, built the same way as the shown rows. */
  rows: AgentTaskRowProps[];
  onSearch: () => void;
}

/**
 * The end of a search in the sidebar: an offer to run the same search on the list that is not showing, and then that list's matches under their own heading.
 * It sits after the shown rows, so a search never has to be repeated by hand to make sure nothing was missed because it was archived.
 */
export function OtherSideSearchSection({ otherSide, status, offerVisible, rows, onSearch }: Props) {
  // Archived tasks are tasks too, so the list that is not Archived is called "active", never "tasks".
  const name = otherSide === 'archived' ? 'archived' : 'active';
  if (status === 'idle') {
    if (!offerVisible) return null;
    return (
      <div className="sidebar-other-side sidebar-other-side--offer">
        <button type="button" className="action-btn sidebar-other-side__offer" onClick={onSearch}>
          {`Search ${name} too`}
        </button>
      </div>
    );
  }

  if (status === 'loading') {
    return (
      <div className="sidebar-other-side" role="status">
        <div className="sidebar-other-side__status">
          <div className="loading-spinner sidebar-other-side__spinner" />
          <span>{`Searching ${name}...`}</span>
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="sidebar-other-side" role="alert">
        <div className="sidebar-other-side__status">
          <WarningIcon size={14} />
          <span>{`Could not search ${name}`}</span>
          <button type="button" className="action-btn" onClick={onSearch}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <section className="sidebar-other-side" aria-label={`Matches in ${name}`}>
      <div className="sidebar-other-side__heading">
        <span className="sidebar-other-side__heading-text">{name === 'archived' ? 'Archived matches' : 'Active matches'}</span>
        <span className="sidebar-other-side__heading-count">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <div className="sidebar-other-side__status">
          <span>{`No matches in ${name}`}</span>
        </div>
      ) : (
        rows.map(row => <AgentTaskRow key={row.id} {...row} />)
      )}
    </section>
  );
}
