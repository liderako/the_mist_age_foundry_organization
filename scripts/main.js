import { HQ_TYPE, MODULE_ID, ORG_TYPE } from "./constants.js";
import { registerDays } from "./days.js";
import { migrateLegacyFeatures } from "./features.js";
import { defineHeadquartersModel } from "./headquarters-model.js";
import { HeadquartersSheet, registerHeadquartersRefresh } from "./headquarters-sheet.js";
import { defineOrganizationModel } from "./organization-model.js";
import { OrganizationSheet } from "./organization-sheet.js";

Hooks.once("init", () => {
	CONFIG.Actor.dataModels[ORG_TYPE] = defineOrganizationModel();
	CONFIG.Actor.dataModels[HQ_TYPE] = defineHeadquartersModel();
	CONFIG.Actor.typeIcons ??= {};
	CONFIG.Actor.typeIcons[ORG_TYPE] = "fa-solid fa-city";
	CONFIG.Actor.typeIcons[HQ_TYPE] = "fa-solid fa-landmark-flag";
	const { Actors } = foundry.documents.collections;
	Actors.registerSheet(MODULE_ID, OrganizationSheet, { types: [ORG_TYPE], makeDefault: true, label: "MIST_ORG.SheetLabel" });
	Actors.registerSheet(MODULE_ID, HeadquartersSheet, { types: [HQ_TYPE], makeDefault: true, label: "MIST_ORG.HeadquartersSheetLabel" });
	registerDays();
	registerHeadquartersRefresh();
	Hooks.once("ready", () => {
		if (game.users.activeGM?.isSelf) {
			migrateLegacyFeatures();
		}
	});
});
