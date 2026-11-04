import { DEFAULT_FEATURE_ICON, RESOURCES } from "./constants.js";

/**
 * Features of a city or headquarters from before features became Daggerheart feature items. Kept only so that old
 * data can be read and turned into items (see migrateLegacyFeatures). Called while the data models define their schemas.
 */
export function featuresField() {
	const fields = foundry.data.fields;
	return new fields.ArrayField(new fields.SchemaField({
		id: new fields.StringField({ required: true, blank: false, initial: () => foundry.utils.randomID() }),
		name: new fields.StringField({ required: true, blank: false, initial: "Feature" }),
		img: new fields.FilePathField({ categories: ["IMAGE"], initial: DEFAULT_FEATURE_ICON }),
		description: new fields.HTMLField({ initial: "" }),
		source: new fields.StringField({ initial: "" })
	}));
}

/**
 * Features a project leaves when it is completed, in its own base or in the headquarters: a copy of a feature item
 * (uuid), or a plain feature made from a name and a description.
 */
export function grantsField() {
	const fields = foundry.data.fields;
	return new fields.ArrayField(new fields.SchemaField({
		uuid: new fields.StringField({ initial: "" }),
		name: new fields.StringField({ required: true, blank: false, initial: "Feature" }),
		img: new fields.FilePathField({ categories: ["IMAGE"], initial: DEFAULT_FEATURE_ICON }),
		// Plain text; each line becomes a paragraph of the feature's description.
		description: new fields.StringField({ initial: "" }),
		target: new fields.StringField({ required: true, choices: ["city", "headquarters"], initial: "city" })
	}));
}

/**
 * Multipliers that active effects change, for example through a feature: what everyone eats and what projects
 * bring of each resource and of people. A headquarters' multipliers apply to every base of its network.
 */
export function modifiersField() {
	const fields = foundry.data.fields;
	const factor = () => new fields.NumberField({ required: true, nullable: false, initial: 1, min: 0 });
	return new fields.SchemaField({
		upkeep: factor(),
		yield: new fields.SchemaField(Object.fromEntries([...RESOURCES, "people"].map(key => [key, factor()])))
	});
}
