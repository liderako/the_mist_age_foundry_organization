export const MODULE_ID = "mist-age-organization";
// The actor sub-types this module adds; module sub-types are prefixed with the module id. An organization is one city
// or base with its own stockpiles, people and projects; a headquarters ties several of them into one network.
export const ORG_TYPE = `${MODULE_ID}.organization`;
export const HQ_TYPE = `${MODULE_ID}.headquarters`;

// Stockpiles of an organization, in the order the sheet shows them. People are counted from groups and NPCs.
export const RESOURCES = ["materials", "supplies", "magic"];
export const RESOURCE_ICONS = {
	materials: "fa-solid fa-cubes",
	supplies: "fa-solid fa-wheat-awn",
	magic: "fa-solid fa-gem",
	people: "fa-solid fa-people-group"
};

// Project statuses, in the order the sheet lists them. A locked project becomes available when a project that
// unlocks it is completed.
export const PROJECT_STATUSES = ["active", "paused", "available", "locked", "completed"];

export const DEFAULT_ORG_ICON = "icons/environment/settlement/house-city.webp";
export const DEFAULT_HQ_ICON = "icons/sundries/flags/banner-flag-white.webp";
export const DEFAULT_PROJECT_ICON = "icons/tools/hand/hammer-and-nail.webp";
export const DEFAULT_FEATURE_ICON = "icons/magic/symbols/star-solid-gold.webp";
