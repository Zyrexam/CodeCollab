import './Sidebar.css';

function relativeTime(ts) {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 10) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

function getInitials(name) {
  return name
    .split(' ')
    .map((w) => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

export default function Sidebar({ name, activityItems }) {
  return (
    <aside className="sidebar">
      <div className="sidebar__section">
        <div className="sidebar__label">Members</div>
        <div className="sidebar__member">
          <div className="sidebar__avatar">{getInitials(name || 'U')}</div>
          <span className="sidebar__member-name">{name || 'user'}</span>
          <span className="sidebar__host-badge">host</span>
          <div className="sidebar__online-dot" />
        </div>
        <button className="sidebar__invite">
          <i className="ti ti-plus" aria-hidden="true" />
          Invite
        </button>
      </div>

      <div className="sidebar__section sidebar__section--activity">
        <div className="sidebar__label">Activity</div>
        {activityItems.map((item, i) => (
          <div key={i} className="sidebar__activity-item">
            <div
              className="sidebar__activity-dot"
              style={{
                background:
                  item.text === 'Code executed'
                    ? 'var(--green)'
                    : 'var(--border-hover)',
              }}
            />
            <div>
              <div className="sidebar__activity-text">{item.text}</div>
              <div className="sidebar__activity-time">
                {relativeTime(item.timestamp)}
              </div>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}
