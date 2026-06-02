import { useEffect, useRef } from 'react';
import './Terminal.css';

const TABS = ['Terminal', 'Problems', 'Activity'];

function relativeTime(ts) {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000);
  if (diff < 10) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

function StatusBadge({ status }) {
  const config = {
    SUCCESS: { icon: 'ti ti-circle-check', cls: 'status-badge--success' },
    FAILED: { icon: 'ti ti-alert-circle', cls: 'status-badge--failed' },
    DEAD_LETTER: { icon: 'ti ti-alert-triangle', cls: 'status-badge--dead' },
    PROCESSING: { icon: 'ti ti-loader', cls: 'status-badge--processing' },
    QUEUED: { icon: 'ti ti-clock', cls: 'status-badge--queued' },
  };
  const c = config[status] || { icon: 'ti ti-question-mark', cls: '' };
  return (
    <span className={`status-badge ${c.cls}`}>
      <i className={c.icon} aria-hidden="true" />
      {status}
    </span>
  );
}

export default function Terminal({
  lines,
  activeTab,
  onTabChange,
  onClear,
  activityItems,
  submissionHistory,
  historyLoading,
}) {
  const outputRef = useRef(null);
  const historyEndRef = useRef(null);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [lines]);

  useEffect(() => {
    if (historyEndRef.current) {
      historyEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [submissionHistory]);

  return (
    <div className="terminal">
      <div className="terminal__header">
        <div className="terminal__tabs">
          {TABS.map((tab) => (
            <button
              key={tab}
              className={`terminal__tab${activeTab === tab.toLowerCase() ? ' terminal__tab--active' : ''}`}
              onClick={() => onTabChange(tab.toLowerCase())}
            >
              {tab}
            </button>
          ))}
        </div>
        <button className="terminal__clear" onClick={onClear}>
          Clear
        </button>
      </div>

      <div
        className="terminal__body"
        ref={outputRef}
        style={{ display: activeTab === 'terminal' ? 'flex' : 'none' }}
      >
        {lines.length === 0 ? (
          <div className="terminal__placeholder">
            <i className="ti ti-terminal-2" aria-hidden="true" />
            <p>Run to see output</p>
          </div>
        ) : (
          <div className="terminal__output">
            {lines.map((line, i) => (
              <div
                key={i}
                className="terminal__line"
                style={{ color: line.color }}
              >
                {line.text}
              </div>
            ))}
          </div>
        )}
      </div>

      <div
        className="terminal__body"
        style={{ display: activeTab === 'problems' ? 'flex' : 'none' }}
      >
        <div className="terminal__placeholder">
          <i className="ti ti-circle-check" aria-hidden="true" />
          <p>No problems detected</p>
        </div>
      </div>

      <div
        className="terminal__body terminal__body--activity"
        style={{ display: activeTab === 'activity' ? 'block' : 'none' }}
      >
        {/* Live activity feed */}
        {activityItems.length > 0 && (
          <div className="terminal__section">
            <div className="terminal__section-title">Live Activity</div>
            {activityItems.map((item, i) => (
              <div key={'act-' + i} className="activity-item">
                <div
                  className="activity-item__dot"
                  style={{
                    background:
                      item.text.includes('successfully')
                        ? 'var(--green)'
                        : item.text.includes('failed')
                        ? 'var(--red)'
                        : 'var(--border-hover)',
                  }}
                />
                <div>
                  <div className="activity-item__text">{item.text}</div>
                  <div className="activity-item__time">{relativeTime(item.timestamp)}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Submission history */}
        <div className="terminal__section">
          <div className="terminal__section-title">Submission History</div>
          {historyLoading ? (
            <div className="terminal__placeholder" style={{ padding: '12px 0' }}>
              <i className="ti ti-loader" aria-hidden="true" />
              <p>Loading history...</p>
            </div>
          ) : submissionHistory && submissionHistory.length > 0 ? (
            submissionHistory.map((sub, i) => (
              <div key={sub.id || i} className="history-item">
                <div className="history-item__header">
                  <StatusBadge status={sub.status} />
                  <span className="history-item__lang mono">{sub.language}</span>
                  {sub.processingTimeMs != null && (
                    <span className="history-item__time-text">
                      {(sub.processingTimeMs / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>
                {sub.userId && (
                  <div className="history-item__meta">
                    by <span className="history-item__user">{sub.userId}</span>
                    {' · '}
                    {relativeTime(sub.createdAt)}
                  </div>
                )}
                <div className="history-item__preview mono">
                  {sub.code && sub.code.slice(0, 200)}
                  {sub.code && sub.code.length > 200 && '...'}
                </div>
              </div>
            ))
          ) : (
            <div className="terminal__placeholder" style={{ padding: '12px 0' }}>
              <i className="ti ti-history" aria-hidden="true" />
              <p>No submissions yet</p>
            </div>
          )}
          <div ref={historyEndRef} />
        </div>
      </div>
    </div>
  );
}
