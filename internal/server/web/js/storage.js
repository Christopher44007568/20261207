// Persists editor settings without coupling them to open chapters.

const STORAGE_KEY = 'css-scroll-snap-editor:v1';

export function loadSettings(storage = safeStorage()) {
	if (!storage) return null;
	try {
		const raw = storage.getItem(STORAGE_KEY);
		return raw ? JSON.parse(raw) : null;
	} catch {
		return null;
	}
}

export function saveSettings(settings, storage = safeStorage()) {
	if (!storage) return false;
	try {
		storage.setItem(STORAGE_KEY, JSON.stringify(settings));
		return true;
	} catch {
		return false;
	}
}

export function clearSettings(storage = safeStorage()) {
	if (!storage) return;
	storage.removeItem(STORAGE_KEY);
}

function safeStorage() {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null;
	}
}
