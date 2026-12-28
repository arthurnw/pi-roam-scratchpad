// Every user-facing text of anw.scratchpad (English and German).

import { scratchpadPlugin } from "./plugin.ts";

export const messages = scratchpadPlugin.messages({
	en: {
		title: "Scratchpad",
		openButton: "Open Scratchpad",
		toolsTitle: "Scratchpad",
		tickRead: "Read scratchpad settings",
		tickUse: "Use scratchpad tools",
		tickEdit: "Change scratchpad settings",
		notPresent: "Not present in this session.",
	},
	de: {
		title: "Scratchpad",
		openButton: "Scratchpad öffnen",
		toolsTitle: "Scratchpad",
		tickRead: "Scratchpad-Einstellungen lesen",
		tickUse: "Scratchpad-Werkzeuge verwenden",
		tickEdit: "Scratchpad-Einstellungen ändern",
		notPresent: "In dieser Sitzung nicht anwesend.",
	},
});
