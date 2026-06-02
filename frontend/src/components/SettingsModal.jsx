import { useEffect, useRef, useState } from 'react';
import './SettingsModal.css';

const STORAGE_KEY = 'codecollab-editor-settings';
const DEFAULT_SETTINGS = {
  fontSize: 13,
  theme: 'vs-dark',
  tabSize: 4,
};

export function loadEditorSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      fontSize: Number(parsed.fontSize) || DEFAULT_SETTINGS.fontSize,
      theme: parsed.theme === 'vs-light' ? 'vs-light' : 'vs-dark',
      tabSize: Math.min(8, Math.max(2, Number(parsed.tabSize) || DEFAULT_SETTINGS.tabSize)),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveEditorSettings(settings) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export default function SettingsModal({
  isOpen,
  onClose,
  onCancel,
  onSave,
  onPreviewChange,
  initialSettings,
  triggerRef,
}) {
  const [fontSize, setFontSize] = useState(initialSettings.fontSize);
  const [theme, setTheme] = useState(initialSettings.theme);
  const [tabSize, setTabSize] = useState(initialSettings.tabSize);
  const panelRef = useRef(null);
  const closeButtonRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setFontSize(initialSettings.fontSize);
    setTheme(initialSettings.theme);
    setTabSize(initialSettings.tabSize);
  }, [isOpen, initialSettings]);

  useEffect(() => {
    if (!isOpen) return;

    const frame = requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
        return;
      }

      if (event.key === 'Tab' && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll(
          'button, input, select, [tabindex]:not([tabindex="-1"])'
        );
        const items = Array.from(focusable).filter((element) => !element.hasAttribute('disabled'));
        if (items.length === 0) return;

        const first = items[0];
        const last = items[items.length - 1];

        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      triggerRef?.current?.focus();
    };
  }, [isOpen, onCancel, triggerRef]);

  useEffect(() => {
    if (!isOpen) return;
    onPreviewChange({ fontSize, theme, tabSize });
  }, [fontSize, theme, tabSize, isOpen, onPreviewChange]);

  if (!isOpen) return null;

  return (
    <div className="settings-modal__overlay" onClick={onCancel}>
      <div
        ref={panelRef}
        className="settings-modal"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="editor-settings-title"
      >
        <div className="settings-modal__header">
          <h2 id="editor-settings-title">Editor Settings</h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="settings-modal__close"
            onClick={onCancel}
            aria-label="Close settings"
          >
            <i className="ti ti-x" aria-hidden="true" />
          </button>
        </div>

        <div className="settings-modal__body">
          <div className="settings-modal__field">
            <label className="settings-modal__label" htmlFor="editor-font-size">Font size</label>
            <div className="settings-modal__range-row">
              <input
                id="editor-font-size"
                type="range"
                min="10"
                max="20"
                step="1"
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
                className="settings-modal__range"
              />
              <span className="settings-modal__value mono">{fontSize}px</span>
            </div>
          </div>

          <div className="settings-modal__field">
            <span className="settings-modal__label">Theme</span>
            <div className="settings-modal__theme-toggle">
              <button
                type="button"
                className={`settings-modal__theme-btn${theme === 'vs-dark' ? ' settings-modal__theme-btn--active' : ''}`}
                onClick={() => setTheme('vs-dark')}
              >
                Dark
              </button>
              <button
                type="button"
                className={`settings-modal__theme-btn${theme === 'vs-light' ? ' settings-modal__theme-btn--active' : ''}`}
                onClick={() => setTheme('vs-light')}
              >
                Light
              </button>
            </div>
          </div>

          <div className="settings-modal__field">
            <label className="settings-modal__label" htmlFor="editor-tab-size">Tab size</label>
            <input
              id="editor-tab-size"
              type="number"
              min="2"
              max="8"
              step="1"
              value={tabSize}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isNaN(next)) return;
                setTabSize(Math.min(8, Math.max(2, next)));
              }}
              className="settings-modal__input mono"
            />
          </div>
        </div>

        <div className="settings-modal__footer">
          <button type="button" className="settings-modal__cancel" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="settings-modal__save"
            onClick={() => onSave({ fontSize, theme, tabSize })}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
