import { copyProject, moveProject, sendCaravan } from "./caravans.js";
import { MODULE_ID, PROJECT_STATUSES, RESOURCES, RESOURCE_ICONS } from "./constants.js";
import { advanceButton, askDays } from "./days.js";
import { FEATURE_ACTIONS, effectViews, featureEffectViews, featureViews } from "./features.js";
import { assignedCount, foodDays, getPopulation, getShortfalls, round, startProject } from "./logic.js";
import { getHeadquarters, getRules, routeFlows } from "./network.js";
import { ProjectConfig } from "./project-config.js";
import { StatsWindow } from "./stats.js";
import { currentDate } from "./time.js";
import { chooseWorkers } from "./workers.js";

const { HandlebarsApplicationMixin } = foundry.applications.api;
const TEMPLATES = `modules/${MODULE_ID}/templates`;
// Default entries added by the add buttons of each list.
const NEW_ENTRIES = {
	groups: () => ({ name: game.i18n.localize("MIST_ORG.People.NewGroup"), count: 0, canWork: true }),
	npcs: () => ({ name: game.i18n.localize("MIST_ORG.People.NewNpc"), canWork: true }),
	religions: () => ({ name: game.i18n.localize("MIST_ORG.Religion.New"), count: 0 })
};

/** "Supplies ×1.25, food ×0.8": the multipliers the active effects set, for the overview. */
export function bonusesText(rules, upkeep) {
	const parts = [...RESOURCES, "people"]
		.filter(key => rules.yield[key] !== 1)
		.map(key => `${game.i18n.localize(`MIST_ORG.Resources.${key}`)} ×${round(rules.yield[key])}`);
	if (upkeep > 0 && round(rules.upkeep / upkeep) !== 1) {
		parts.push(`${game.i18n.localize("MIST_ORG.Overview.Upkeep")} ×${round(rules.upkeep / upkeep)}`);
	}
	return parts.join(", ");
}

function localize(key, data) {
	return data ? game.i18n.format(`MIST_ORG.${key}`, data) : game.i18n.localize(`MIST_ORG.${key}`);
}

/**
 * Sheet of an organization: stockpiles and the calendar, projects with their workers, groups of people and NPCs, and
 * religions. Counts and names are edited in place; projects in their own editor. Only the GM moves days.
 */
export class OrganizationSheet extends HandlebarsApplicationMixin(foundry.applications.sheets.ActorSheetV2) {
	static DEFAULT_OPTIONS = {
		classes: ["mist-org"],
		position: { width: 860, height: 800 },
		window: { resizable: true },
		form: { submitOnChange: true },
		actions: {
			nextDay: OrganizationSheet.#onNextDay,
			openStats: OrganizationSheet.#onOpenStats,
			passDays: OrganizationSheet.#onPassDays,
			createProject: OrganizationSheet.#onCreateProject,
			editProject: OrganizationSheet.#onEditProject,
			deleteProject: OrganizationSheet.#onDeleteProject,
			startProject: OrganizationSheet.#onStartProject,
			pauseProject: OrganizationSheet.#onPauseProject,
			resumeProject: OrganizationSheet.#onResumeProject,
			assignWorkers: OrganizationSheet.#onAssignWorkers,
			unlockProject: OrganizationSheet.#onUnlockProject,
			reopenProject: OrganizationSheet.#onReopenProject,
			addEntry: OrganizationSheet.#onAddEntry,
			deleteEntry: OrganizationSheet.#onDeleteEntry,
			openNpc: OrganizationSheet.#onOpenNpc,
			unlinkNpc: OrganizationSheet.#onUnlinkNpc,
			openHeadquarters: OrganizationSheet.#onOpenHeadquarters,
			sendCaravan: OrganizationSheet.#onSendCaravan,
			moveProject: OrganizationSheet.#onMoveProject,
			copyProject: OrganizationSheet.#onCopyProject,
			...FEATURE_ACTIONS
		}
	};

	static PARTS = {
		header: { template: `${TEMPLATES}/sheet-header.hbs` },
		tabs: { template: "templates/generic/tab-navigation.hbs" },
		overview: { template: `${TEMPLATES}/sheet-overview.hbs`, scrollable: [""] },
		projects: { template: `${TEMPLATES}/sheet-projects.hbs`, scrollable: [""] },
		features: { template: `${TEMPLATES}/features.hbs`, scrollable: [""] },
		effects: { template: `${TEMPLATES}/effects.hbs`, scrollable: [""] },
		people: { template: `${TEMPLATES}/sheet-people.hbs`, scrollable: [""] },
		religion: { template: `${TEMPLATES}/sheet-religion.hbs`, scrollable: [""] }
	};

	static TABS = {
		primary: {
			tabs: [
				{ id: "overview", icon: "fa-solid fa-landmark-flag" },
				{ id: "projects", icon: "fa-solid fa-hammer" },
				{ id: "features", icon: "fa-solid fa-star" },
				{ id: "effects", icon: "fa-solid fa-wand-magic-sparkles" },
				{ id: "people", icon: "fa-solid fa-people-group" },
				{ id: "religion", icon: "fa-solid fa-place-of-worship" }
			],
			initial: "overview",
			labelPrefix: "MIST_ORG.Tabs"
		}
	};

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		const actor = this.document;
		const system = actor.system;
		// Head counts and food with the active effects of this base and of its headquarters.
		const rules = getRules(actor);
		const population = getPopulation(system, { upkeep: rules.upkeep });
		const groupName = id => system.groups.find(group => group.id === id)?.name ?? "?";
		const npcName = id => system.npcs.find(npc => npc.id === id)?.name ?? "?";
		const projectName = id => system.projects.find(project => project.id === id)?.name ?? "";

		const resources = RESOURCES.map(key => {
			const { value, max } = system.resources[key];
			return {
				key,
				icon: RESOURCE_ICONS[key],
				label: localize(`Resources.${key}`),
				value,
				max,
				// Red below zero, and above the capacity, which gains may go past.
				negative: value < 0 || (max !== null && value > max),
				percent: max ? Math.max(0, Math.min(100, Math.round(value / max * 100))) : null
			};
		});
		const isGM = game.user.isGM;
		const headquarters = getHeadquarters(actor);
		const enrich = html => foundry.applications.ux.TextEditor.implementation.enrichHTML(html ?? "", { relativeTo: actor, secrets: actor.isOwner });
		const views = await Promise.all(system.projects.map(async project => ({
			...this.#projectView(project, { groupName, npcName, projectName }),
			canMove: Boolean(headquarters) && project.status !== "active",
			canCopy: Boolean(headquarters),
			description: await enrich(project.description)
		})));
		const sections = PROJECT_STATUSES.filter(status => isGM || status !== "locked").map(status => ({
			status,
			label: localize(`Status.${status}`),
			projects: views.filter(project => project.status === status)
		})).filter(section => section.projects.length || ["active", "available"].includes(section.status));

		return Object.assign(context, {
			actor,
			system,
			isGM,
			editable: this.isEditable,
			date: currentDate(headquarters ?? actor),
			headquarters: headquarters && { name: headquarters.name, img: headquarters.img },
			resources,
			people: {
				icon: RESOURCE_ICONS.people,
				...population,
				max: system.peopleCapacity,
				short: population.free < 0
			},
			foodDays: foodDays(system, rules, routeFlows(actor)),
			bonuses: bonusesText(rules, system.upkeep),
			sections,
			groups: system.groups.map(group => ({ ...group, busy: population.busyGroups[group.id] ?? 0 })),
			npcs: system.npcs.map(npc => {
				const linked = npc.uuid ? fromUuidSync(npc.uuid, { strict: false }) : null;
				return { ...npc, img: linked?.img ?? "icons/svg/mystery-man.svg", linked: Boolean(linked), project: projectName(population.busyNpcs[npc.id]) };
			}),
			religions: system.religions.map(religion => ({
				...religion,
				percent: population.total ? round(religion.count / population.total * 100, 0) : 0
			})),
			religionTotal: system.religions.reduce((total, religion) => total + religion.count, 0),
			enrichedDescription: await enrich(system.description),
			featureGroups: [{ uuid: actor.uuid, editable: this.isEditable, features: await featureViews(actor), effects: effectViews(actor), featureEffects: featureEffectViews(actor) }]
		});
	}

	async _preparePartContext(partId, context, options) {
		context = await super._preparePartContext(partId, context, options);
		if (partId in context.tabs) {
			context.tab = context.tabs[partId];
		}
		return context;
	}

	/** What the projects tab shows of a project. */
	#projectView(project, { groupName, npcName, projectName }) {
		const resourceLabel = key => localize(`Resources.${key}`);
		const assigned = assignedCount(project);
		const names = [
			...project.assigned.groups.map(group => `${groupName(group.id)} × ${group.count}`),
			...project.assigned.npcs.map(npcName)
		];
		const rewards = project.rewards.map(reward => {
			const amount = reward.mode === "range" ? `+${reward.min}–${reward.max}` : (reward.amount < 0 ? `−${-reward.amount}` : `+${reward.amount}`);
			const target = reward.target.startsWith("group:") ? groupName(reward.target.slice(6)) : resourceLabel(reward.target);
			const chance = reward.chance < 1 ? ` (${Math.round(reward.chance * 100)}%)` : "";
			const per = reward.per > 0 ? ` ${localize("Reward.PerText", { per: reward.per })}` : "";
			return `${amount} ${target}${per}${chance}`;
		});
		const costText = (cost, per) => {
			const amounts = RESOURCES.filter(key => cost[key]).map(key => `${cost[key]} ${resourceLabel(key)}`).join(", ");
			return amounts && per > 0 ? `${amounts} ${localize("Reward.PerText", { per })}` : amounts;
		};
		return {
			...project,
			ongoing: project.days === 0,
			percent: project.days ? Math.min(100, Math.round(project.progress / project.days * 100)) : 0,
			cost: costText(project.cost, project.costPer),
			dailyCost: costText(project.dailyCost, project.dailyCostPer),
			rewards: rewards.join(", "),
			assigned,
			// An active project occupies its required workers even when nobody is named for them yet.
			occupied: project.status === "active" ? Math.max(project.workers, assigned) : assigned,
			names: names.join(", "),
			unnamed: project.status === "active" ? Math.max(0, project.workers - assigned) : 0,
			unlocks: project.unlocks.map(projectName).filter(Boolean).join(", "),
			grants: (project.grants ?? []).map(grant => (grant.target === "headquarters" ? `${grant.name} (${localize("Features.Target.headquarters")})` : grant.name)).join(", "),
			canStart: project.status === "available",
			canPause: project.status === "active",
			canResume: project.status === "paused",
			canAssign: project.status === "active",
			canUnlock: project.status === "locked",
			canReopen: project.status === "completed"
		};
	}

	async _onRender(context, options) {
		await super._onRender(context, options);
		if (!this.isEditable) {
			for (const input of this.element.querySelectorAll("input, select, textarea, prose-mirror")) {
				input.disabled = true;
			}
		}
	}

	/** List inputs are named lists.<list>.<id>.<field>; they update that entry of the list. */
	_processFormData(event, form, formData) {
		const data = super._processFormData(event, form, formData);
		const lists = data.lists;
		delete data.lists;
		if (lists) {
			const source = this.document.system.toObject();
			data.system ??= {};
			for (const [list, changes] of Object.entries(lists)) {
				data.system[list] = source[list].map(entry => (changes[entry.id] ? { ...entry, ...changes[entry.id] } : entry));
			}
		}
		return data;
	}

	/** An actor dropped on the people tab joins as an NPC linked to it, or links the NPC row it was dropped on. */
	async _onDropActor(event, actor) {
		if (!this.isEditable || actor.uuid === this.document.uuid) {
			return null;
		}
		const npcs = this.document.system.toObject().npcs;
		const rowId = event.target.closest("[data-npc-id]")?.dataset.npcId;
		const row = npcs.find(npc => npc.id === rowId);
		if (row) {
			row.uuid = actor.uuid;
		} else if (npcs.some(npc => npc.uuid === actor.uuid)) {
			return null;
		} else {
			npcs.push({ ...NEW_ENTRIES.npcs(), name: actor.name, uuid: actor.uuid });
		}
		await this.document.update({ "system.npcs": npcs });
		return actor;
	}

	/** A base takes Daggerheart features, with their effects; other items belong to characters. */
	async _onDropItem(event, item) {
		return item.type === "feature" ? super._onDropItem(event, item) : null;
	}

	#project(target) {
		const id = target.closest("[data-project-id]").dataset.projectId;
		return this.document.system.projects.find(project => project.id === id);
	}

	async #updateProject(id, changes) {
		const projects = this.document.system.toObject().projects;
		Object.assign(projects.find(project => project.id === id), changes);
		await this.document.update({ "system.projects": projects });
	}

	static #onOpenStats() {
		StatsWindow.open(this.document);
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

	static #onCreateProject() {
		new ProjectConfig(this.document).render({ force: true });
	}

	static #onEditProject(event, target) {
		new ProjectConfig(this.document, this.#project(target).id).render({ force: true });
	}

	static async #onDeleteProject(event, target) {
		const project = this.#project(target);
		const confirmed = await foundry.applications.api.DialogV2.confirm({
			window: { title: localize("Project.Delete") },
			content: `<p>${localize("Project.DeleteConfirm", { name: foundry.utils.escapeHTML(project.name) })}</p>`
		});
		if (!confirmed) {
			return;
		}
		const projects = this.document.system.toObject().projects
			.filter(entry => entry.id !== project.id)
			.map(entry => ({ ...entry, unlocks: entry.unlocks.filter(id => id !== project.id) }));
		await this.document.update({ "system.projects": projects });
	}

	/** Chooses the workers, checks the cost and starts the project, paying its cost. */
	static async #onStartProject(event, target) {
		const project = this.#project(target);
		const assigned = await chooseWorkers(this.document, project, { button: localize("Project.Start") });
		if (!assigned) {
			return;
		}
		const data = this.document.system.toObject();
		const shortfalls = getShortfalls(data, project, assigned);
		const missing = Object.entries(shortfalls).map(([key, amount]) => `${amount} ${localize(`Resources.${key}`)}`);
		const people = Math.max(project.workers, assigned.groups.reduce((sum, group) => sum + group.count, 0) + assigned.npcs.length);
		if (people > this.document.system.population.free) {
			missing.push(localize("Project.MissingPeople", { count: people - this.document.system.population.free }));
		}
		if (missing.length) {
			const confirmed = await foundry.applications.api.DialogV2.confirm({
				window: { title: localize("Project.Start") },
				content: `<p>${localize("Project.Shortfall", { missing: foundry.utils.escapeHTML(missing.join(", ")) })}</p>`
			});
			if (!confirmed) {
				return;
			}
		}
		await this.document.update({ system: startProject(data, project.id, assigned) });
	}

	static async #onPauseProject(event, target) {
		await this.#updateProject(this.#project(target).id, { status: "paused" });
	}

	/** A paused project keeps its progress; its workers are chosen again, since they may have other work by now. */
	static async #onResumeProject(event, target) {
		const project = this.#project(target);
		const assigned = await chooseWorkers(this.document, project, { button: localize("Project.Resume") });
		if (assigned) {
			await this.#updateProject(project.id, { status: "active", assigned });
		}
	}

	static async #onAssignWorkers(event, target) {
		const project = this.#project(target);
		const assigned = await chooseWorkers(this.document, project, { button: localize("Workers.Save") });
		if (assigned) {
			await this.#updateProject(project.id, { assigned });
		}
	}

	static async #onUnlockProject(event, target) {
		await this.#updateProject(this.#project(target).id, { status: "available" });
	}

	static async #onReopenProject(event, target) {
		await this.#updateProject(this.#project(target).id, { status: "available", progress: 0, assigned: { groups: [], npcs: [] } });
	}

	static async #onAddEntry(event, target) {
		const list = target.dataset.list;
		const entries = this.document.system.toObject()[list];
		entries.push(NEW_ENTRIES[list]());
		await this.document.update({ [`system.${list}`]: entries });
	}

	/** Removes a group, NPC or religion; people removed from a list also leave the projects they worked on. */
	static async #onDeleteEntry(event, target) {
		const { list } = target.dataset;
		const id = target.closest("[data-entry-id]").dataset.entryId;
		const data = this.document.system.toObject();
		const entry = data[list].find(item => item.id === id);
		const confirmed = event.shiftKey || await foundry.applications.api.DialogV2.confirm({
			window: { title: localize("DeleteTitle") },
			content: `<p>${localize("DeleteConfirm", { name: foundry.utils.escapeHTML(entry.name) })}</p>`
		});
		if (!confirmed) {
			return;
		}
		const changes = { [`system.${list}`]: data[list].filter(item => item.id !== id) };
		if (list === "groups" || list === "npcs") {
			changes["system.projects"] = data.projects.map(project => ({
				...project,
				assigned: {
					groups: project.assigned.groups.filter(group => group.id !== id),
					npcs: project.assigned.npcs.filter(npc => npc !== id)
				},
				rewards: project.rewards.filter(reward => reward.target !== `group:${id}`)
			}));
		}
		await this.document.update(changes);
	}

	static async #onOpenNpc(event, target) {
		const npc = this.document.system.npcs.find(entry => entry.id === target.closest("[data-entry-id]").dataset.entryId);
		const actor = npc?.uuid ? await fromUuid(npc.uuid) : null;
		actor?.sheet.render({ force: true });
	}

	static #onOpenHeadquarters() {
		getHeadquarters(this.document)?.sheet.render({ force: true });
	}

	static async #onSendCaravan() {
		await sendCaravan(this.document);
	}

	static async #onMoveProject(event, target) {
		await moveProject(this.document, this.#project(target).id);
	}

	static async #onCopyProject(event, target) {
		await copyProject(this.document, this.#project(target).id);
	}

	static async #onUnlinkNpc(event, target) {
		const id = target.closest("[data-entry-id]").dataset.entryId;
		const npcs = this.document.system.toObject().npcs.map(npc => (npc.id === id ? { ...npc, uuid: "" } : npc));
		await this.document.update({ "system.npcs": npcs });
	}
}
