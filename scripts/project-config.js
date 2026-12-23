import { MODULE_ID, PROJECT_STATUSES, RESOURCES } from "./constants.js";
import { ensureGroup, groupKey, networkGroups } from "./network.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Editor of one project of an organization; also creates a project when no id is given. */
export class ProjectConfig extends HandlebarsApplicationMixin(ApplicationV2) {
	constructor(actor, projectId = null, options = {}) {
		super(options);
		this.actor = actor;
		const source = actor.system.toObject().projects.find(project => project.id === projectId);
		// The project being edited. Rewards added or removed stay here until the form is saved.
		this.project = source ?? {
			...actor.system.schema.getField("projects").element.getInitialValue(),
			name: game.i18n.localize("MIST_ORG.Project.New")
		};
		this.isNew = !source;
	}

	static DEFAULT_OPTIONS = {
		tag: "form",
		classes: ["mist-org-project-config"],
		window: { icon: "fa-solid fa-hammer", resizable: true, contentClasses: ["standard-form"] },
		position: { width: 640, height: 760 },
		form: { handler: ProjectConfig.#onSubmit, closeOnSubmit: true },
		actions: {
			addReward: ProjectConfig.#onAddReward,
			removeReward: ProjectConfig.#onRemoveReward,
			addGrant: ProjectConfig.#onAddGrant,
			removeGrant: ProjectConfig.#onRemoveGrant,
			unlinkGrant: ProjectConfig.#onUnlinkGrant
		}
	};

	static PARTS = {
		form: { template: `modules/${MODULE_ID}/templates/project-config.hbs`, scrollable: [""] },
		footer: { template: "templates/generic/form-footer.hbs" }
	};

	get title() {
		return `${game.i18n.localize("MIST_ORG.Project.Title")}: ${this.project.name}`;
	}

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		const project = this.project;
		const resourceLabel = key => game.i18n.localize(`MIST_ORG.Resources.${key}`);
		// The city's own groups, then groups of other cities of the network; those are added to this city when it saves.
		const own = new Set(this.actor.system.groups.map(group => groupKey(group.name)));
		const elsewhere = [...networkGroups(this.actor).entries()].filter(([key]) => !own.has(key));
		const targets = [
			...RESOURCES.map(key => ({ value: key, label: resourceLabel(key) })),
			...this.actor.system.groups.map(group => ({ value: `group:${group.id}`, label: `${resourceLabel("people")}: ${group.name}` })),
			...elsewhere.map(([, group]) => ({
				value: `name:${group.name}`,
				label: `${resourceLabel("people")}: ${group.name} ${game.i18n.localize("MIST_ORG.Reward.NewGroup")}`
			}))
		];
		return Object.assign(context, {
			project,
			statuses: PROJECT_STATUSES.map(status => ({ value: status, label: game.i18n.localize(`MIST_ORG.Status.${status}`), selected: status === project.status })),
			costs: RESOURCES.map(key => ({ key, label: resourceLabel(key), value: project.cost[key] })),
			dailyCosts: RESOURCES.map(key => ({ key, label: resourceLabel(key), value: project.dailyCost[key] })),
			rewards: project.rewards.map((reward, index) => ({
				...reward,
				index,
				chancePercent: Math.round(reward.chance * 100),
				targets: targets.map(target => ({ ...target, selected: target.value === reward.target }))
			})),
			grants: (project.grants ?? []).map((grant, index) => ({
				...grant,
				index,
				linked: Boolean(grant.uuid),
				targets: ["city", "headquarters"].map(value => ({ value, label: game.i18n.localize(`MIST_ORG.Features.Target.${value}`), selected: value === grant.target }))
			})),
			others: this.actor.system.projects.filter(other => other.id !== project.id).map(other => ({
				id: other.id,
				name: other.name,
				status: game.i18n.localize(`MIST_ORG.Status.${other.status}`),
				checked: project.unlocks.includes(other.id)
			})),
			enrichedDescription: await foundry.applications.ux.TextEditor.implementation.enrichHTML(project.description, { relativeTo: this.actor }),
			buttons: [{ type: "submit", icon: "fa-solid fa-floppy-disk", label: this.isNew ? "MIST_ORG.Project.Create" : "MIST_ORG.Project.Save" }]
		});
	}

	async _onRender(context, options) {
		await super._onRender(context, options);
		// A Daggerheart feature dropped on the features section is granted as it is, effects included.
		const grants = this.element.querySelector(".mist-org-grants");
		grants?.addEventListener("dragover", event => event.preventDefault());
		grants?.addEventListener("drop", event => this.#onDropGrant(event));
		// A fixed reward shows its amount, a range reward its bounds.
		for (const select of this.element.querySelectorAll("select[data-reward-mode]")) {
			select.addEventListener("change", () => {
				select.closest(".mist-org-reward").dataset.mode = select.value;
			});
		}
	}

	/** Reads the form into the project being edited. */
	#readForm() {
		const data = foundry.utils.expandObject(new foundry.applications.ux.FormDataExtended(this.element).object);
		const project = this.project;
		const img = data.img || project.img;
		const number = (value, fallback = 0) => (value !== null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : fallback);
		Object.assign(project, {
			name: data.name?.trim() || project.name,
			img,
			status: data.status,
			days: Math.max(0, Math.round(number(data.days))),
			progress: Math.max(0, Math.round(number(data.progress))),
			repeat: Boolean(data.repeat),
			workers: Math.max(0, Math.round(number(data.workers))),
			description: data.description ?? project.description,
			cost: Object.fromEntries(RESOURCES.map(key => [key, Math.max(0, number(data.cost?.[key]))])),
			costPer: Math.max(0, number(data.costPer)),
			dailyCost: Object.fromEntries(RESOURCES.map(key => [key, Math.max(0, number(data.dailyCost?.[key]))])),
			dailyCostPer: Math.max(0, number(data.dailyCostPer)),
			rewards: Object.entries(data.rewards ?? {}).sort(([a], [b]) => Number(a) - Number(b)).map(([, reward]) => ({
				target: reward.target,
				mode: reward.mode,
				amount: number(reward.amount),
				min: number(reward.min),
				max: number(reward.max),
				whole: Boolean(reward.whole),
				chance: Math.min(1, Math.max(0, number(reward.chance, 100) / 100)),
				per: Math.max(0, number(reward.per))
			})),
			unlocks: Object.entries(data.unlocks ?? {}).filter(([, checked]) => checked).map(([id]) => id),
			grants: Object.entries(data.grants ?? {}).sort(([a], [b]) => Number(a) - Number(b)).map(([, grant]) => ({
				uuid: grant.uuid ?? "",
				name: grant.name?.trim() || game.i18n.localize("MIST_ORG.Features.New"),
				img: grant.img || img,
				description: grant.description ?? "",
				target: grant.target === "headquarters" ? "headquarters" : "city"
			}))
		});
	}

	static async #onAddReward() {
		this.#readForm();
		this.project.rewards.push({ target: "supplies", mode: "fixed", amount: 0, min: 0, max: 0, whole: false, chance: 1, per: 0 });
		this.render();
	}

	static async #onRemoveReward(event, target) {
		this.#readForm();
		this.project.rewards.splice(Number(target.dataset.index), 1);
		this.render();
	}

	/** A new feature to grant takes the project's own image. */
	static async #onAddGrant() {
		this.#readForm();
		(this.project.grants ??= []).push({ name: game.i18n.localize("MIST_ORG.Features.New"), img: this.project.img, description: "", target: "city" });
		this.render();
	}

	async #onDropGrant(event) {
		event.preventDefault();
		const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
		const item = data?.type === "Item" ? await fromUuid(data.uuid) : null;
		if (item?.type !== "feature") {
			return;
		}
		this.#readForm();
		(this.project.grants ??= []).push({ uuid: item.uuid, name: item.name, img: item.img, description: "", target: "city" });
		this.render();
	}

	/** Keeps the name and image but stops copying the item, so the feature is made from the text instead. */
	static async #onUnlinkGrant(event, target) {
		this.#readForm();
		this.project.grants[Number(target.dataset.index)].uuid = "";
		this.render();
	}

	static async #onRemoveGrant(event, target) {
		this.#readForm();
		this.project.grants.splice(Number(target.dataset.index), 1);
		this.render();
	}

	static async #onSubmit() {
		this.#readForm();
		const data = this.actor.system.toObject();
		// A reward to a group of another city gets a group of that name here, with nobody in it yet.
		const network = networkGroups(this.actor);
		for (const reward of this.project.rewards.filter(entry => entry.target.startsWith("name:"))) {
			const name = reward.target.slice(5);
			reward.target = `group:${ensureGroup(data, name, network.get(groupKey(name))?.canWork ?? true)}`;
		}
		const index = data.projects.findIndex(project => project.id === this.project.id);
		if (index >= 0) {
			data.projects[index] = this.project;
		} else {
			data.projects.push(this.project);
		}
		await this.actor.update({ "system.groups": data.groups, "system.projects": data.projects });
	}
}
