import { cancelCaravan, copyProject, deleteRoute, editRoute, sendCaravan, sendRouteNow, toggleRoute } from "./caravans.js";
import { DEFAULT_ORG_ICON, HQ_TYPE, MODULE_ID, ORG_TYPE, PROJECT_STATUSES, RESOURCES, RESOURCE_ICONS } from "./constants.js";
import { advanceButton, alertText, askDays, cargoText } from "./days.js";
import { FEATURE_ACTIONS, effectViews, featureEffectViews, featureViews } from "./features.js";
import { assignedCount, dailyFlow, foodDays, getAlerts, getPopulation, round } from "./logic.js";
import { cityFlow, flowView, getCities, getRules, mergeFlows, networkDay } from "./network.js";
import { ProjectConfig } from "./project-config.js";
import { currentDate, worldDay } from "./time.js";

const { HandlebarsApplicationMixin } = foundry.applications.api;
const TEMPLATES = `modules/${MODULE_ID}/templates`;

function localize(key, data) {
	return data ? game.i18n.format(`MIST_ORG.${key}`, data) : game.i18n.localize(`MIST_ORG.${key}`);
}

/** "4 / 4" for an active project, counting required workers nobody is named for; "4 needed" for the others. */
function workersText(project) {
	const assigned = assignedCount(project);
	if (!project.workers && !assigned) {
		return "";
	}
	if (project.status !== "active") {
		return localize("Project.Needs", { count: project.workers });
	}
	return `${Math.max(project.workers, assigned)}${project.workers ? ` / ${project.workers}` : ""}`;
}

function sum(values) {
	return values.reduce((total, value) => total + value, 0);
}

/** Groups by name across cities: the first spelling of each name, in order of first appearance. */
function uniqueNames(lists) {
	const seen = new Map();
	for (const entry of lists.flat()) {
		const key = entry.name.trim().toLowerCase();
		if (!seen.has(key)) {
			seen.set(key, entry.name);
		}
	}
	return [...seen.entries()];
}

/**
 * Sheet of a headquarters: the macro view of a network of cities. It lists every city with its people, stockpiles and
 * alerts, all projects by city, where each group and NPC is, caravans on the road and faiths by city. Days pass here
 * for all cities at once.
 */
export class HeadquartersSheet extends HandlebarsApplicationMixin(foundry.applications.sheets.ActorSheetV2) {
	// Which projects the projects tab shows: a status or "all".
	#projectFilter = "active";

	static DEFAULT_OPTIONS = {
		classes: ["mist-org", "mist-org-hq"],
		position: { width: 980, height: 800 },
		window: { resizable: true },
		form: { submitOnChange: true },
		actions: {
			nextDay: HeadquartersSheet.#onNextDay,
			passDays: HeadquartersSheet.#onPassDays,
			createCity: HeadquartersSheet.#onCreateCity,
			openCity: HeadquartersSheet.#onOpenCity,
			detachCity: HeadquartersSheet.#onDetachCity,
			sendCaravan: HeadquartersSheet.#onSendCaravan,
			cancelCaravan: HeadquartersSheet.#onCancelCaravan,
			editProject: HeadquartersSheet.#onEditProject,
			copyProject: HeadquartersSheet.#onCopyProject,
			openActor: HeadquartersSheet.#onOpenActor,
			createRoute: HeadquartersSheet.#onCreateRoute,
			editRoute: HeadquartersSheet.#onEditRoute,
			deleteRoute: HeadquartersSheet.#onDeleteRoute,
			toggleRoute: HeadquartersSheet.#onToggleRoute,
			sendRouteNow: HeadquartersSheet.#onSendRouteNow,
			...FEATURE_ACTIONS
		}
	};

	static PARTS = {
		header: { template: `${TEMPLATES}/hq-header.hbs` },
		tabs: { template: "templates/generic/tab-navigation.hbs" },
		network: { template: `${TEMPLATES}/hq-network.hbs`, scrollable: [""] },
		projects: { template: `${TEMPLATES}/hq-projects.hbs`, scrollable: [""] },
		features: { template: `${TEMPLATES}/features.hbs`, scrollable: [""] },
		effects: { template: `${TEMPLATES}/effects.hbs`, scrollable: [""] },
		people: { template: `${TEMPLATES}/hq-people.hbs`, scrollable: [""] },
		caravans: { template: `${TEMPLATES}/hq-caravans.hbs`, scrollable: [""] },
		religion: { template: `${TEMPLATES}/hq-religion.hbs`, scrollable: [""] }
	};

	static TABS = {
		primary: {
			tabs: [
				{ id: "network", icon: "fa-solid fa-map-location-dot" },
				{ id: "projects", icon: "fa-solid fa-hammer" },
				{ id: "features", icon: "fa-solid fa-star" },
				{ id: "effects", icon: "fa-solid fa-wand-magic-sparkles" },
				{ id: "people", icon: "fa-solid fa-people-group" },
				{ id: "caravans", icon: "fa-solid fa-horse" },
				{ id: "religion", icon: "fa-solid fa-place-of-worship" }
			],
			initial: "network",
			labelPrefix: "MIST_ORG.Tabs"
		}
	};

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		const hq = this.document;
		const isGM = game.user.isGM;
		// Players see the cities they may see; the GM sees all.
		const cities = getCities(hq).filter(city => city.testUserPermission(game.user, "OBSERVER"));
		const today = networkDay(hq);

		const flows = [];
		const cityViews = cities.map(city => {
			const data = city.system;
			const rules = getRules(city);
			const population = getPopulation(data, { upkeep: rules.upkeep });
			const flow = cityFlow(city, rules);
			// The network's totals leave the supply routes out: what one base sends, another gets.
			flows.push({ name: city.name, flow: dailyFlow(data, rules) });
			return {
				uuid: city.uuid,
				name: city.name,
				img: city.img,
				// The GM edits a city's stockpiles right in the table: found or bought materials and supplies.
				editable: city.isOwner,
				total: population.total,
				max: data.peopleCapacity,
				free: population.free,
				short: population.free < 0,
				resources: RESOURCES.map(key => ({
					key,
					value: data.resources[key].value,
					max: data.resources[key].max,
					// Red below zero, and above the capacity, which gains may go past.
					negative: data.resources[key].value < 0 || (data.resources[key].max !== null && data.resources[key].value > data.resources[key].max),
					flow: flowView(flow[key])
				})),
				foodDays: foodDays(data, rules),
				active: data.projects.filter(project => project.status === "active").length,
				available: data.projects.filter(project => project.status === "available").length,
				alerts: alertText(getAlerts(data, hq.system.alertFoodDays, rules))
			};
		});
		const totals = {
			total: sum(cityViews.map(city => city.total)),
			free: sum(cityViews.map(city => city.free)),
			active: sum(cityViews.map(city => city.active)),
			available: sum(cityViews.map(city => city.available)),
			resources: RESOURCES.map(key => ({
				value: round(sum(cities.map(city => city.system.resources[key].value))),
				flow: flowView(mergeFlows(flows.map(({ name, flow }) => ({ name, entry: flow[key] }))))
			}))
		};

		const filter = this.#projectFilter;
		const projectGroups = cities.map(city => {
			const data = city.system;
			const groupName = id => data.groups.find(group => group.id === id)?.name ?? "?";
			const npcName = id => data.npcs.find(npc => npc.id === id)?.name ?? "?";
			const projects = data.projects
				.filter(project => (filter === "all" || project.status === filter) && (isGM || project.status !== "locked"))
				.map(project => ({
					id: project.id,
					name: project.name,
					img: project.img,
					status: localize(`Status.${project.status}`),
					progress: project.days === 0 ? localize("Project.Ongoing") : localize("Project.DaysOf", { progress: project.progress, days: project.days }),
					percent: project.days ? Math.min(100, Math.round(project.progress / project.days * 100)) : 0,
					ongoing: project.days === 0,
					workers: workersText(project),
					names: [
						...project.assigned.groups.map(group => `${groupName(group.id)} × ${group.count}`),
						...project.assigned.npcs.map(npcName)
					].join(", ")
				}));
			return { uuid: city.uuid, name: city.name, projects, editable: city.isOwner };
		}).filter(group => group.projects.length);

		const groupNames = uniqueNames(cities.map(city => city.system.groups));
		const countIn = (city, key) => sum(city.system.groups.filter(group => group.name.trim().toLowerCase() === key).map(group => group.count));
		const peopleRows = groupNames.map(([key, name]) => {
			const counts = cities.map(city => countIn(city, key));
			return { name, counts, total: sum(counts) };
		});
		const npcs = cities.flatMap(city => {
			const population = city.system.population;
			return city.system.npcs.map(npc => {
				const linked = npc.uuid ? fromUuidSync(npc.uuid, { strict: false }) : null;
				const projectId = population.busyNpcs[npc.id];
				return {
					name: npc.name,
					role: npc.role,
					img: linked?.img ?? "icons/svg/mystery-man.svg",
					uuid: linked ? npc.uuid : "",
					city: city.name,
					project: city.system.projects.find(project => project.id === projectId)?.name ?? ""
				};
			});
		}).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));

		const cityName = uuid => fromUuidSync(uuid, { strict: false })?.name ?? "?";
		const caravans = hq.system.caravans.map(caravan => ({
			id: caravan.id,
			from: cityName(caravan.from),
			to: cityName(caravan.to),
			cargo: cargoText(caravan),
			left: Math.max(0, caravan.arrives - today)
		}));
		const routes = hq.system.routes.map(route => {
			const cargo = {
				resources: Object.fromEntries(RESOURCES.map(key => [key, route.resources[key].amount])),
				groups: route.groups,
				npcs: []
			};
			const reserves = RESOURCES.filter(key => route.resources[key].amount > 0 && route.resources[key].reserve > 0)
				.map(key => `${route.resources[key].reserve} ${localize(`Resources.${key}`)}`);
			return {
				id: route.id,
				from: cityName(route.from),
				to: cityName(route.to),
				cargo: cargoText(cargo),
				reserve: reserves.join(", "),
				every: localize("Routes.Every", { days: route.interval }),
				travel: route.travel ? localize("Caravans.InDays", { days: route.travel }) : localize("Routes.Delivered"),
				next: route.active ? Math.max(0, route.next - today) : null,
				active: route.active
			};
		});

		const faithNames = uniqueNames(cities.map(city => city.system.religions));
		const faithIn = (city, key) => sum(city.system.religions.filter(religion => religion.name.trim().toLowerCase() === key).map(religion => religion.count));
		const religionRows = faithNames.map(([key, name]) => {
			const counts = cities.map(city => faithIn(city, key));
			const total = sum(counts);
			return { name, counts, total, percent: totals.total ? Math.round(total / totals.total * 100) : 0 };
		});

		return Object.assign(context, {
			actor: hq,
			system: hq.system,
			isGM,
			editable: this.isEditable,
			date: currentDate(this.document),
			icons: RESOURCE_ICONS,
			resourceLabels: RESOURCES.map(key => ({ key, icon: RESOURCE_ICONS[key], label: localize(`Resources.${key}`) })),
			cities: cityViews,
			totals,
			filter,
			filters: ["all", ...PROJECT_STATUSES].filter(status => isGM || status !== "locked").map(status => ({
				value: status,
				label: status === "all" ? localize("Network.AllProjects") : localize(`Status.${status}`),
				selected: status === filter
			})),
			projectGroups,
			cityNames: cityViews.map(city => city.name),
			peopleRows,
			npcs,
			caravans,
			routes,
			religionRows,
			enrichedDescription: await foundry.applications.ux.TextEditor.implementation.enrichHTML(hq.system.description ?? "", { relativeTo: hq, secrets: hq.isOwner }),
			// The headquarters' own features first, then each city's.
			featureGroups: [
				{ uuid: hq.uuid, heading: hq.name, img: hq.img, editable: this.isEditable, features: await featureViews(hq), effects: effectViews(hq), featureEffects: featureEffectViews(hq) },
				...await Promise.all(cities.map(async city => ({ uuid: city.uuid, heading: city.name, img: city.img, editable: city.isOwner, features: await featureViews(city), effects: effectViews(city), featureEffects: featureEffectViews(city) })))
			]
		});
	}

	async _preparePartContext(partId, context, options) {
		context = await super._preparePartContext(partId, context, options);
		if (partId in context.tabs) {
			context.tab = context.tabs[partId];
		}
		return context;
	}

	async _onRender(context, options) {
		await super._onRender(context, options);
		this.element.querySelector("[data-project-filter]")?.addEventListener("change", event => {
			this.#projectFilter = event.target.value;
			this.render({ parts: ["projects"] });
		});
		// A stockpile typed in the network table goes to that city. The inputs have no name, so the headquarters' own form
		// leaves them out.
		for (const input of this.element.querySelectorAll("input.city-resource")) {
			input.addEventListener("change", async event => {
				event.stopPropagation();
				const city = this.#city(input);
				const value = Number(input.value);
				if (!city?.isOwner || !Number.isFinite(value)) {
					return;
				}
				await city.update({ [`system.resources.${input.dataset.resource}.value`]: round(value) });
			});
		}
	}

	/** An organization dropped here joins this network as a city. */
	async _onDropActor(event, actor) {
		if (!this.isEditable || actor.type !== ORG_TYPE) {
			return null;
		}
		await actor.update({ "system.headquarters": this.document.uuid });
		return actor;
	}

	/** A feature dropped on a base's list in the features tab goes to that base; anywhere else, to the headquarters. */
	async _onDropItem(event, item) {
		if (item.type !== "feature" || !this.isEditable) {
			return null;
		}
		const uuid = event.target.closest("[data-actor-uuid]")?.dataset.actorUuid;
		const city = uuid && uuid !== this.document.uuid ? fromUuidSync(uuid, { strict: false }) : null;
		if (city?.isOwner) {
			const [created] = await city.createEmbeddedDocuments("Item", [item.toObject()]);
			return created ?? null;
		}
		return super._onDropItem(event, item);
	}

	#city(target) {
		const uuid = target.closest("[data-city-uuid]").dataset.cityUuid;
		return fromUuidSync(uuid, { strict: false });
	}

	static async #onNextDay() {
		await advanceButton(this.document, 1);
	}

	static async #onPassDays() {
		const days = await askDays();
		if (days > 0) {
			await advanceButton(this.document, days);
		}
	}

	/** A new city of this network, named by the GM; it starts empty. */
	static async #onCreateCity() {
		const name = await foundry.applications.api.DialogV2.prompt({
			window: { title: localize("Network.NewCity"), icon: "fa-solid fa-city" },
			content: `<div class="form-group"><label>${localize("Network.CityName")}</label><div class="form-fields"><input type="text" name="name" autofocus></div></div>`,
			ok: { label: localize("Network.Create"), callback: (event, button) => button.form.elements.name.value.trim() }
		});
		if (!name) {
			return;
		}
		const hq = this.document;
		const city = await Actor.implementation.create({
			name,
			type: ORG_TYPE,
			img: DEFAULT_ORG_ICON,
			folder: hq.folder?.id ?? null,
			ownership: foundry.utils.deepClone(hq.ownership),
			system: { headquarters: hq.uuid, day: networkDay(hq) }
		});
		city?.sheet.render({ force: true });
	}

	static #onOpenCity(event, target) {
		this.#city(target)?.sheet.render({ force: true });
	}

	/** The city leaves the network and counts its own days from today. */
	static async #onDetachCity(event, target) {
		const city = this.#city(target);
		const confirmed = await foundry.applications.api.DialogV2.confirm({
			window: { title: localize("Network.Detach") },
			content: `<p>${localize("Network.DetachConfirm", { name: foundry.utils.escapeHTML(city.name) })}</p>`
		});
		if (confirmed) {
			await city.update({ "system.headquarters": "", "system.day": worldDay() });
		}
	}

	static async #onSendCaravan(event, target) {
		await sendCaravan(this.#city(target));
	}

	static async #onCancelCaravan(event, target) {
		await cancelCaravan(this.document, target.closest("[data-caravan-id]").dataset.caravanId);
	}

	static #onEditProject(event, target) {
		new ProjectConfig(this.#city(target), target.closest("[data-project-id]").dataset.projectId).render({ force: true });
	}

	static async #onCopyProject(event, target) {
		await copyProject(this.#city(target), target.closest("[data-project-id]").dataset.projectId);
	}

	static async #onOpenActor(event, target) {
		const actor = await fromUuid(target.dataset.uuid);
		actor?.sheet.render({ force: true });
	}

	#routeId(target) {
		return target.closest("[data-route-id]").dataset.routeId;
	}

	static async #onCreateRoute() {
		await editRoute(this.document);
	}

	static async #onEditRoute(event, target) {
		await editRoute(this.document, this.#routeId(target));
	}

	static async #onDeleteRoute(event, target) {
		await deleteRoute(this.document, this.#routeId(target));
	}

	static async #onToggleRoute(event, target) {
		await toggleRoute(this.document, this.#routeId(target));
	}

	static async #onSendRouteNow(event, target) {
		await sendRouteNow(this.document, this.#routeId(target));
	}
}

/** Rerenders the open sheets of actors of a type. */
function renderOpenSheets(type) {
	for (const app of foundry.applications.instances.values()) {
		if (app.rendered && app.document?.type === type) {
			app.render();
		}
	}
}

/**
 * Keeps open sheets current across the network: a headquarters shows its cities, a city shows its headquarters' name.
 * Called during init.
 */
export function registerHeadquartersRefresh() {
	const refreshHeadquarters = foundry.utils.debounce(() => renderOpenSheets(HQ_TYPE), 100);
	const refreshCities = foundry.utils.debounce(() => renderOpenSheets(ORG_TYPE), 100);
	const onActor = actor => {
		if (actor.type === ORG_TYPE) {
			refreshHeadquarters();
		} else if (actor.type === HQ_TYPE) {
			refreshCities();
		}
	};
	Hooks.on("createActor", onActor);
	Hooks.on("updateActor", onActor);
	Hooks.on("deleteActor", onActor);
	// Features and effects change what a base shows: its own, or its feature's (an effect on an item on an actor).
	for (const hook of ["createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
		Hooks.on(hook, document => {
			const actor = document.parent?.documentName === "Actor" ? document.parent : document.parent?.parent;
			if (actor?.documentName === "Actor") {
				onActor(actor);
			}
		});
	}
}
