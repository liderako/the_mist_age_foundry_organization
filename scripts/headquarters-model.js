import { DEFAULT_HQ_ICON, RESOURCES } from "./constants.js";
import { featuresField, modifiersField } from "./fields.js";

/**
 * Data of a headquarters actor: the network of cities (organizations that name it as their headquarters), the caravans
 * travelling between them and the day count they share. Called during init, after the system's init.
 */
export function defineHeadquartersModel() {
	const fields = foundry.data.fields;
	const Base = Object.getPrototypeOf(CONFIG.Actor.dataModels.npc);
	const number = (options = {}) => new fields.NumberField({ required: true, nullable: false, initial: 0, ...options });
	const count = () => number({ integer: true, min: 0 });

	return class HeadquartersData extends Base {
		static DEFAULT_ICON = DEFAULT_HQ_ICON;

		static get metadata() {
			return foundry.utils.mergeObject(super.metadata, {
				label: "TYPES.Actor.mist-age-organization.headquarters",
				type: "headquarters",
				hasResistances: false,
				hasAttribution: false,
				hasInventory: false,
				settingSheet: null
			});
		}

		static defineSchema() {
			return {
				...super.defineSchema(),
				features: featuresField(),
				modifiers: modifiersField(),
				followTime: new fields.BooleanField({ initial: false }),
				// The last day already counted for all cities of the network.
				day: new fields.NumberField({ nullable: true, initial: null, integer: true }),
				// A city with supplies for fewer days than this is flagged.
				alertFoodDays: number({ integer: true, min: 0, initial: 5 }),
				caravans: new fields.ArrayField(new fields.SchemaField({
					id: new fields.StringField({ required: true, blank: false, initial: () => foundry.utils.randomID() }),
					from: new fields.StringField({ initial: "" }),
					to: new fields.StringField({ initial: "" }),
					departed: number({ integer: true }),
					arrives: number({ integer: true }),
					resources: new fields.SchemaField(Object.fromEntries(RESOURCES.map(key => [key, number({ min: 0 })]))),
					// People travel as group counts, joined by name to the groups of the city they reach.
					groups: new fields.ArrayField(new fields.SchemaField({
						name: new fields.StringField({ required: true, blank: false, initial: "Group" }),
						count: count(),
						canWork: new fields.BooleanField({ initial: true })
					})),
					npcs: new fields.ArrayField(new fields.SchemaField({
						id: new fields.StringField(),
						name: new fields.StringField({ required: true, blank: false, initial: "NPC" }),
						uuid: new fields.StringField({ initial: "" }),
						role: new fields.StringField({ initial: "" }),
						canWork: new fields.BooleanField({ initial: true })
					}))
				})),
				// Supply routes: a caravan with the same cargo leaves on its own every few days.
				routes: new fields.ArrayField(new fields.SchemaField({
					id: new fields.StringField({ required: true, blank: false, initial: () => foundry.utils.randomID() }),
					from: new fields.StringField({ initial: "" }),
					to: new fields.StringField({ initial: "" }),
					active: new fields.BooleanField({ initial: true }),
					interval: number({ integer: true, min: 1, initial: 1 }),
					travel: number({ integer: true, min: 0, initial: 1 }),
					// The day of the next departure.
					next: number({ integer: true }),
					// Each caravan takes up to the amount, leaving the reserve in the city it leaves.
					resources: new fields.SchemaField(Object.fromEntries(RESOURCES.map(key => [key, new fields.SchemaField({
						amount: number({ min: 0 }),
						reserve: number({ min: 0 })
					})]))),
					// Free people of the groups of these names go along.
					groups: new fields.ArrayField(new fields.SchemaField({
						name: new fields.StringField({ required: true, blank: false, initial: "Group" }),
						count: count()
					}))
				}))
			};
		}

		/** A headquarters holds Daggerheart feature items, which carry its effects; nothing else. */
		isItemValid(source) {
			return source.type === "feature";
		}
	};
}
