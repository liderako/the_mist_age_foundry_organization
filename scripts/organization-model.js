import { DEFAULT_ORG_ICON, DEFAULT_PROJECT_ICON, PROJECT_STATUSES, RESOURCES } from "./constants.js";
import { featuresField, grantsField, modifiersField } from "./fields.js";
import { getPopulation } from "./logic.js";

/**
 * Data of an organization actor: stockpiles, groups of people, NPCs, religions and projects. It extends the Daggerheart
 * base actor model, so system code that reads actor metadata works with it. Called during init, after the system's init.
 */
export function defineOrganizationModel() {
	const fields = foundry.data.fields;
	const Base = Object.getPrototypeOf(CONFIG.Actor.dataModels.npc);
	const id = () => new fields.StringField({ required: true, blank: false, initial: () => foundry.utils.randomID() });
	const name = initial => new fields.StringField({ required: true, blank: false, initial });
	const number = (options = {}) => new fields.NumberField({ required: true, nullable: false, initial: 0, ...options });
	const count = () => number({ integer: true, min: 0 });

	return class OrganizationData extends Base {
		static DEFAULT_ICON = DEFAULT_ORG_ICON;

		static get metadata() {
			return foundry.utils.mergeObject(super.metadata, {
				label: "TYPES.Actor.mist-age-organization.organization",
				type: "organization",
				hasResistances: false,
				hasAttribution: false,
				hasInventory: false,
				settingSheet: null
			});
		}

		static defineSchema() {
			const resource = () => new fields.SchemaField({
				value: number(),
				// Capacity of the stockpile; gains may go past it, and the sheets show it over the limit in red. Null for no limit.
				max: new fields.NumberField({ nullable: true, initial: null, min: 0 })
			});
			return {
				...super.defineSchema(),
				resources: new fields.SchemaField(Object.fromEntries(RESOURCES.map(key => [key, resource()]))),
				peopleCapacity: new fields.NumberField({ nullable: true, initial: null, integer: true, min: 0 }),
				// Supplies one person eats per day.
				upkeep: number({ initial: 0.01, min: 0 }),
				modifiers: modifiersField(),
				// The headquarters actor this city belongs to; its days are then counted by the headquarters.
				headquarters: new fields.StringField({ initial: "" }),
				// Days pass with the world time (Simple Calendar or core); otherwise only the sheet's day button moves them.
				followTime: new fields.BooleanField({ initial: false }),
				// The last world day already counted, so each day is counted once.
				day: new fields.NumberField({ nullable: true, initial: null, integer: true }),
				groups: new fields.ArrayField(new fields.SchemaField({
					id: id(),
					name: name("Group"),
					count: count(),
					canWork: new fields.BooleanField({ initial: true })
				})),
				npcs: new fields.ArrayField(new fields.SchemaField({
					id: id(),
					name: name("NPC"),
					// A linked actor, opened from the sheet and shown with its portrait.
					uuid: new fields.StringField({ initial: "" }),
					role: new fields.StringField({ initial: "" }),
					canWork: new fields.BooleanField({ initial: true })
				})),
				religions: new fields.ArrayField(new fields.SchemaField({
					id: id(),
					name: name("Religion"),
					count: count()
				})),
				projects: new fields.ArrayField(new fields.SchemaField({
					id: id(),
					name: name("Project"),
					img: new fields.FilePathField({ categories: ["IMAGE"], initial: DEFAULT_PROJECT_ICON }),
					description: new fields.HTMLField({ initial: "" }),
					status: new fields.StringField({ required: true, choices: PROJECT_STATUSES, initial: "available" }),
					// Days of work for one cycle; 0 for a project that just keeps going, like a workshop in use.
					days: count(),
					progress: count(),
					repeat: new fields.BooleanField({ initial: false }),
					// Paid once, when the project starts.
					cost: new fields.SchemaField(Object.fromEntries(RESOURCES.map(key => [key, number({ min: 0 })]))),
					// 0: the cost as it is; N: the cost for every N people starting the project, so 1 per 10 people is 3
					// with 30 of them.
					costPer: number({ min: 0 }),
					// Paid every day the project is active, on its last day too; per N people working on it, like costPer.
					dailyCost: new fields.SchemaField(Object.fromEntries(RESOURCES.map(key => [key, number({ min: 0 })]))),
					dailyCostPer: number({ min: 0 }),
					workers: count(),
					assigned: new fields.SchemaField({
						groups: new fields.ArrayField(new fields.SchemaField({ id: new fields.StringField(), count: count() })),
						npcs: new fields.ArrayField(new fields.StringField())
					}),
					// Given at the end of each cycle: to a resource, or "group:<id>" to add people to that group.
					rewards: new fields.ArrayField(new fields.SchemaField({
						target: new fields.StringField({ required: true, initial: "supplies" }),
						mode: new fields.StringField({ required: true, choices: ["fixed", "range"], initial: "fixed" }),
						amount: number(),
						min: number(),
						max: number(),
						whole: new fields.BooleanField({ initial: false }),
						chance: number({ initial: 1, min: 0, max: 1 }),
						// 0: the amount as it is; N: the amount for every N people working on the project, so 0.1 per 10
						// people is 0.3 with 30 of them.
						per: number({ min: 0 })
					})),
					// Locked projects that become available when this one is completed.
					unlocks: new fields.ArrayField(new fields.StringField()),
					grants: grantsField()
				})),
				features: featuresField()
			};
		}

		prepareDerivedData() {
			super.prepareDerivedData();
			this.population = getPopulation(this, { upkeep: this.upkeep * this.modifiers.upkeep });
		}

		/** A base holds Daggerheart feature items, which carry its effects; nothing else. */
		isItemValid(source) {
			return source.type === "feature";
		}
	};
}
