// Shared HTTP route paths and note-image URL mapping used by both server.ts and web.tsx.

export const MERMAID_SCRIPT_PATH = "/_anw_scratchpad/mermaid.min.js";
export const NOTE_IMAGE_URL_PREFIX = "/_anw_scratchpad/note-image/";
export const NOTE_IMAGE_ROUTE = `${NOTE_IMAGE_URL_PREFIX}:session/:file`;

const NOTE_IMAGE_STORAGE_PREFIX = "note-images/";

/** Build the storage-relative path for a note image route request. */
export function noteImageRelPath(session: string, file: string): string {
	return `${NOTE_IMAGE_STORAGE_PREFIX}${session}/${file}`;
}

/** Map a storage-relative note image path to its HTTP route URL. */
export function noteImageUrl(relPath: string): string {
	if (relPath.startsWith(NOTE_IMAGE_STORAGE_PREFIX)) {
		return `${NOTE_IMAGE_URL_PREFIX}${relPath.slice(NOTE_IMAGE_STORAGE_PREFIX.length)}`;
	}
	return relPath;
}
