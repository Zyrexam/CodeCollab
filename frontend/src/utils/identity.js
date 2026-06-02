const USER_ID_KEY = 'cc_user_id';
const DISPLAY_NAME_KEY = 'cc_display_name';

/**
 * Returns a stable, persistent userId using crypto.randomUUID().
 * Generated once per browser and stored in localStorage.
 * Never depends on roomId or display name.
 */
export function getUserId() {
  let id = localStorage.getItem(USER_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(USER_ID_KEY, id);
  }
  return id;
}

/**
 * Returns the previously saved display name, or an empty string if none.
 */
export function getSavedName() {
  return localStorage.getItem(DISPLAY_NAME_KEY) || '';
}

/**
 * Persists the display name in localStorage so it survives page reloads.
 */
export function saveName(name) {
  localStorage.setItem(DISPLAY_NAME_KEY, name);
}
