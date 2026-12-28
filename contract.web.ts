// Web contract for anw.scratchpad: the ScratchpadPane side-part token.

import { plugin } from "@earendil-works/pi-roam/v1/web";

const scratchpadWeb = plugin("anw.scratchpad");

/** Side pane showing the session's Scratchpad. */
export const ScratchpadPane = scratchpadWeb.sidePart<undefined>("pane");
