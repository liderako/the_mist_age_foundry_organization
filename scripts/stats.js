import { HQ_TYPE, MODULE_ID, RESOURCES, RESOURCE_ICONS } from "./constants.js";
import { dailyFlow, foodDays, getPopulation, round } from "./logic.js";
import { cityFlow, getCities, getHeadquarters, getRules } from "./network.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const KEYS = [...RESOURCES, "people"];

function localize(key, data) {
	return data ? game.i18n.format(`MIST_ORG.${key}`, data) : game.i18n.localize(`MIST_ORG.${key}`);
}

function signed(amount) {
	return amount > 0 ? `+${amount}` : `${amount}`;
}

/** A cell of the table: the amount with its sign and colour, or empty. */
function cell(amount) {
	if (!amount) {
		return { text: "", css: "" };
	}
	return { text: signed(round(amount)), css: amount > 0 ? "gain" : "spend" };
}

/**
 * One base's day as a table: a row for each source (project, food, supply route) with what it brings or takes of each
 * resource and of people, then gains, spending, the change, the stock and, for what runs out, in how many days.
 */
function cityTable(city, flow) {
	const names = [];
	for (const key of KEYS) {
		for (const source of flow[key].sources) {
			if (!names.includes(source.name)) {
				names.push(source.name);
			}
		}
	}
	// Food last, under the projects.
	names.sort((a, b) => Number(a === "upkeep") - Number(b === "upkeep"));
	const sourceName = name => name === "upkeep" ? localize("Overview.Upkeep") : name;
	const rows = names.map(name => ({
		name: sourceName(name),
		cells: KEYS.map(key => cell(flow[key].sources.find(source => source.name === name)?.amount))
	}));
	const stock = key => key === "people" ? getPopulation(city.system).total : city.system.resources[key].value;
	return {
		rows,
		gain: KEYS.map(key => cell(flow[key].gain)),
		spend: KEYS.map(key => cell(-flow[key].spend)),
		net: KEYS.map(key => cell(flow[key].net)),
		stock: KEYS.map(key => round(stock(key))),
		// Supplies with nothing coming in: food only, as if every project stopped.
		onlyFood: KEYS.map(key => key === "supplies" ? foodDays(city.system, getRules(city), [], { onlyFood: true }) ?? "" : ""),
		lasts: KEYS.map(key => {
			const value = stock(key);
			return flow[key].net < 0 && value > 0 ? Math.floor(value / -flow[key].net) : "";
		})
	};
}

/**
 * Statistics of a base or a headquarters: what comes in and goes out on an average day, by source. For a headquarters,
 * a line per base and the network's sum first, then each base's table.
 */
export class StatsWindow extends HandlebarsApplicationMixin(ApplicationV2) {
	static DEFAULT_OPTIONS = {
		classes: ["mist-org", "mist-org-stats"],
		position: { width: 760, height: 600 },
		window: { resizable: true, icon: "fa-solid fa-chart-column" },
		actions: {
			openCity: StatsWindow.#onOpenCity
		}
	};

	static PARTS = {
		stats: { template: `modules/${MODULE_ID}/templates/stats.hbs`, scrollable: [""] }
	};

	/** Opens the statistics of an actor, or brings its open window to the front. */
	static open(actor) {
		const existing = foundry.applications.instances.get(`mist-org-stats-${actor.id}`);
		if (existing) {
			existing.render({ force: true });
			existing.bringToFront();
			return existing;
		}
		return new StatsWindow({ actor, id: `mist-org-stats-${actor.id}` }).render({ force: true });
	}

	#actor;
	#hook;

	constructor(options) {
		super(options);
		this.#actor = options.actor;
	}

	get title() {
		return localize("Stats.Title", { name: this.#actor.name });
	}

	/** The actors whose changes change these numbers. */
	#related() {
		const hq = this.#actor.type === HQ_TYPE ? this.#actor : getHeadquarters(this.#actor);
		return new Set([this.#actor, ...(hq ? [hq, ...getCities(hq)] : [])]);
	}

	_onFirstRender(context, options) {
		super._onFirstRender(context, options);
		this.#hook = Hooks.on("updateActor", actor => {
			if (this.#related().has(actor)) {
				this.render();
			}
		});
	}

	_onClose(options) {
		super._onClose(options);
		Hooks.off("updateActor", this.#hook);
	}

	async _prepareContext(options) {
		const columns = KEYS.map(key => ({ icon: RESOURCE_ICONS[key], label: localize(`Resources.${key}`) }));
		const actor = this.#actor;
		const isHq = actor.type === HQ_TYPE;
		const cities = (isHq ? getCities(actor) : [actor]).filter(city => city.testUserPermission(game.user, "OBSERVER"));
		const views = cities.map(city => {
			const flow = cityFlow(city, getRules(city));
			return { uuid: city.uuid, name: city.name, img: city.img, flow, table: cityTable(city, flow) };
		});
		let network = null;
		if (isHq && views.length) {
			// The network's sum leaves the supply routes out: what one base sends, another gets.
			const own = cities.map(city => dailyFlow(city.system, getRules(city)));
			const total = key => round(own.reduce((sum, flow) => sum + flow[key].net, 0));
			network = {
				rows: views.map((view, index) => ({ uuid: view.uuid, name: view.name, img: view.img, cells: KEYS.map(key => cell(own[index][key].net)) })),
				total: KEYS.map(key => cell(total(key)))
			};
		}
		return { columns, isHq, network, cities: views };
	}

	static async #onOpenCity(event, target) {
		const city = await fromUuid(target.closest("[data-city-uuid]").dataset.cityUuid);
		city?.sheet.render({ force: true });
	}
}
