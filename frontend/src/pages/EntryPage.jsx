import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { getUserId, getSavedName, saveName } from '../utils/identity';
import './EntryPage.css';

const LANGUAGES = ['Python', 'Java', 'C++'];

function generateRoomId() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let id = 'CC-';
  for (let i = 0; i < 6; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

export default function EntryPage() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('create');

  const [createName, setCreateName] = useState(() => getSavedName());
  const [createLang, setCreateLang] = useState('Python');

  const [joinRoomId, setJoinRoomId] = useState('');
  const [joinName, setJoinName] = useState('');

  // Persist display name whenever it changes so it survives page reloads
  useEffect(() => {
    if (createName.trim()) {
      saveName(createName.trim());
    }
  }, [createName]);

  const userId = getUserId();

  function handleCreate(e) {
    e.preventDefault();
    const roomId = generateRoomId();
    const name = createName.trim() || 'user';
    saveName(name);
    navigate(`/room?roomId=${roomId}&name=${encodeURIComponent(name)}&lang=${encodeURIComponent(createLang)}&userId=${encodeURIComponent(userId)}`);
  }

  function handleJoin(e) {
    e.preventDefault();
    const roomId = joinRoomId.trim() || generateRoomId();
    const name = joinName.trim() || 'user';
    saveName(name);
    navigate(`/room?roomId=${roomId}&name=${encodeURIComponent(name)}&lang=Python&userId=${encodeURIComponent(userId)}`);
  }

  return (
    <div className="entry">
      <nav className="entry__nav">
        <div className="entry__logo">
          <div className="entry__logo-mark">CC</div>
          <span className="entry__logo-name">CodeCollab</span>
        </div>
        <div className="entry__stats">
          <div className="entry__stat">
            <div className="entry__stat-dot" />
            3 active rooms
          </div>
          <div className="entry__stat">
            <i className="ti ti-users" aria-hidden="true" />
            7 online
          </div>
        </div>
      </nav>

      <main className="entry__body">
        <div className="entry__grid">
          <div className="entry__left">
            <h1 className="entry__heading">
              Code together,<br />
              <span className="entry__heading-accent">ship faster.</span>
            </h1>
            <p className="entry__sub">
              Shared editor, live terminal, zero setup. Create a room or drop into one.
            </p>
          </div>

          <div className="entry__card">
            <div className="entry__tabs">
              <button
                className={`entry__tab${activeTab === 'create' ? ' entry__tab--active' : ''}`}
                onClick={() => setActiveTab('create')}
              >
                Create room
              </button>
              <button
                className={`entry__tab${activeTab === 'join' ? ' entry__tab--active' : ''}`}
                onClick={() => setActiveTab('join')}
              >
                Join room
              </button>
            </div>

            {activeTab === 'create' && (
              <form className="entry__form" onSubmit={handleCreate}>
                <div className="entry__field">
                  <label className="entry__label" htmlFor="create-name">Your name</label>
                  <input
                    id="create-name"
                    className="entry__input"
                    type="text"
                    placeholder="e.g. mohit"
                    value={createName}
                    onChange={(e) => setCreateName(e.target.value)}
                  />
                </div>
                <div className="entry__field">
                  <label className="entry__label" htmlFor="create-lang">Language</label>
                  <div className="entry__select-wrap">
                    <select
                      id="create-lang"
                      className="entry__input entry__select"
                      value={createLang}
                      onChange={(e) => setCreateLang(e.target.value)}
                    >
                      {LANGUAGES.map((l) => (
                        <option key={l} value={l}>{l}</option>
                      ))}
                    </select>
                    <i className="ti ti-chevron-down entry__select-icon" aria-hidden="true" />
                  </div>
                </div>
                <button type="submit" className="entry__btn">
                  <i className="ti ti-arrow-right" aria-hidden="true" />
                  Create and enter room
                </button>
              </form>
            )}

            {activeTab === 'join' && (
              <form className="entry__form" onSubmit={handleJoin}>
                <div className="entry__field">
                  <label className="entry__label" htmlFor="join-id">Room ID</label>
                  <input
                    id="join-id"
                    className="entry__input entry__input--mono"
                    type="text"
                    placeholder="e.g. CC-B0FAE9"
                    value={joinRoomId}
                    onChange={(e) => setJoinRoomId(e.target.value.toUpperCase())}
                  />
                </div>
                <div className="entry__field">
                  <label className="entry__label" htmlFor="join-name">Your name</label>
                  <input
                    id="join-name"
                    className="entry__input"
                    type="text"
                    placeholder="e.g. priya"
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                  />
                </div>
                <button type="submit" className="entry__btn">
                  <i className="ti ti-door-enter" aria-hidden="true" />
                  Join room
                </button>
              </form>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
