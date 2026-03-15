/*
 * jw9j MultiLookup PCF Control
 * ===========================
 * Supports multi-select for N:N and 1:N relationships
 * Specifically designed for China 21Vianet (21V) Dynamics 365 environment
 *
 * Key 21V considerations:
 *  - API base URL: https://<org>.crm.dynamics.cn/api/data/v9.2/
 *  - The control auto-detects the environment URL from window.location.origin
 *  - associateRecord / disassociateRecord are implemented via raw fetch (OData $ref)
 *    because the PCF v1.3.4 WebApi type does not expose those methods.
 *  - contextInfo (entityId/entityType) is accessed via (context as any).mode.contextInfo
 *    which is available at runtime in Model-Driven Apps even if not typed in the SDK.
 *
 * Relationship type options:
 *  - "nn"    : Many-to-Many  → uses $ref OData endpoint to associate/disassociate
 *  - "1n"    : One-to-Many   → updates foreign key field on the child record
 *  - "field" : Stores comma-separated IDs into a bound text field (no direct relationship ops)
 *
 * Author: jw9j
 * Version: 1.0.0
 */

import { IInputs, IOutputs } from "./generated/ManifestTypes";

// ========================
// Types & Interfaces
// ========================

interface LookupItem {
  id: string;
  displayName: string;
  secondaryText?: string;
  entityType: string;
}

interface ODataResponse {
  value: Record<string, unknown>[];
  "@odata.nextLink"?: string;
}

// Runtime context info available in Model-Driven Apps
interface RuntimeContextInfo {
  entityId: string;
  entityTypeName: string;
  entityRecordName?: string;
}

type RelationshipType = "nn" | "1n" | "field";

// ========================
// Constants
// ========================
const SEARCH_DEBOUNCE_MS = 300;
const DEFAULT_MAX_ITEMS = 50;
const WEBAPI_VERSION = "v9.2";

// ========================
// API Helper: fetch with Dataverse headers
// ========================
async function dataverseFetch(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const headers: Record<string, string> = {
    "OData-MaxVersion": "4.0",
    "OData-Version": "4.0",
    Accept: "application/json",
    "Content-Type": "application/json; charset=utf-8",
    Prefer: "odata.include-annotations=OData.Community.Display.V1.FormattedValue",
    ...(options.headers as Record<string, string> | undefined),
  };
  return fetch(url, {
    ...options,
    headers,
    credentials: "include",
  });
}

// ========================
// Main Control Class
// ========================
export class MultiLookup
  implements ComponentFramework.StandardControl<IInputs, IOutputs>
{
  // PCF context
  private _context!: ComponentFramework.Context<IInputs>;
  private _notifyOutputChanged!: () => void;

  // DOM elements
  private _container!: HTMLDivElement;
  private _inputBox!: HTMLDivElement;
  private _searchInput!: HTMLInputElement;
  private _dropdown!: HTMLDivElement;
  private _tagsContainer!: HTMLDivElement;
  private _clearBtn!: HTMLButtonElement;

  // State
  private _selectedItems: LookupItem[] = [];
  private _dropdownItems: LookupItem[] = [];
  private _isOpen = false;
  private _isLoading = false;
  private _searchText = "";
  private _debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private _keyboardIndex = -1;
  private _currentEntityId = "";
  private _currentEntityType = "";

  // Config from properties
  private _targetEntity = "";
  private _displayFields: string[] = [];
  private _searchField = "";
  private _relationshipName = "";
  private _relationshipType: RelationshipType = "field";
  private _maxItems = DEFAULT_MAX_ITEMS;
  private _placeholder = "搜索并选择...";
  private _filterQuery = "";

  // API base URL (auto-detected for 21V)
  private _apiBaseUrl = "";

  // Bound event handlers
  private _documentClickHandler: (e: MouseEvent) => void;
  private _documentKeydownHandler: (e: KeyboardEvent) => void;

  constructor() {
    this._documentClickHandler = this._onDocumentClick.bind(this);
    this._documentKeydownHandler = this._onDocumentKeydown.bind(this);
  }

  // ========================
  // PCF Lifecycle
  // ========================

  public init(
    context: ComponentFramework.Context<IInputs>,
    notifyOutputChanged: () => void,
    _state: ComponentFramework.Dictionary,
    container: HTMLDivElement
  ): void {
    this._context = context;
    this._notifyOutputChanged = notifyOutputChanged;
    this._container = container;

    this._detectApiBaseUrl();
    this._readProperties();
    this._buildUI();
    document.addEventListener("click", this._documentClickHandler);
    document.addEventListener("keydown", this._documentKeydownHandler);

    // Load initial selected items async
    this._loadInitialSelectedItems();
  }

  public updateView(context: ComponentFramework.Context<IInputs>): void {
    this._context = context;
    this._readProperties();
    this._setDisabled(context.mode.isControlDisabled);
  }

  public getOutputs(): IOutputs {
    return {
      boundField: this._selectedItems.map((i) => i.id).join(","),
    };
  }

  public destroy(): void {
    document.removeEventListener("click", this._documentClickHandler);
    document.removeEventListener("keydown", this._documentKeydownHandler);
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
  }

  // ========================
  // 21V API URL Detection
  // ========================

  /**
   * Detects the correct API base URL from the current page origin.
   *
   * 21Vianet China environments use:
   *   https://<org>.crm.dynamics.cn
   *
   * Global environments use:
   *   https://<org>.crm[N].dynamics.com
   *
   * The PCF control runs inside the Dataverse form, so window.location.origin
   * IS the environment URL — no additional detection needed.
   */
  private _detectApiBaseUrl(): void {
    try {
      const origin = window.location.origin;
      this._apiBaseUrl = `${origin}/api/data/${WEBAPI_VERSION}`;
    } catch {
      // Fallback for test harness
      this._apiBaseUrl = `/api/data/${WEBAPI_VERSION}`;
    }
  }

  // ========================
  // Properties
  // ========================

  private _readProperties(): void {
    const p = this._context.parameters;

    this._targetEntity = (p.targetEntity.raw ?? "").trim().toLowerCase();
    this._searchField = (p.searchField.raw ?? "").trim();
    this._relationshipName = (p.relationshipName.raw ?? "").trim();
    this._filterQuery = (p.filterQuery.raw ?? "").trim();

    const relType = (p.relationshipType.raw ?? "field").trim().toLowerCase();
    this._relationshipType = (
      ["nn", "1n", "field"].includes(relType) ? relType : "field"
    ) as RelationshipType;

    const maxItems = p.maxItems.raw;
    this._maxItems =
      typeof maxItems === "number" && maxItems > 0
        ? maxItems
        : DEFAULT_MAX_ITEMS;

    this._placeholder = (p.placeholderText.raw ?? "搜索并选择...").trim();

    const displayFieldsRaw = (p.displayFields.raw ?? "").trim();
    this._displayFields = displayFieldsRaw
      ? displayFieldsRaw
          .split(",")
          .map((f: string) => f.trim())
          .filter(Boolean)
      : [this._searchField];

    // -------------------------------------------------------
    // Get current record context (entityId & entityType)
    // PCF SDK v1.3.4 does not expose mode.contextInfo in types,
    // but it IS available at runtime in Model-Driven Apps.
    // We use (context as any) to access it safely.
    // -------------------------------------------------------
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const modeAny = this._context.mode as any;
    if (modeAny.contextInfo) {
      const info: RuntimeContextInfo = modeAny.contextInfo;
      this._currentEntityId = (info.entityId ?? "").replace(/[{}]/g, "");
      this._currentEntityType = (info.entityTypeName ?? "").toLowerCase();
    }

    if (this._searchInput && !this._selectedItems.length) {
      this._searchInput.placeholder = this._placeholder;
    }
  }

  // ========================
  // UI Construction
  // ========================

  private _buildUI(): void {
    const root = document.createElement("div");
    root.className = "jw9j-multilookup-container";
    root.setAttribute("role", "combobox");
    root.setAttribute("aria-expanded", "false");
    root.setAttribute("aria-haspopup", "listbox");

    // Input box
    this._inputBox = document.createElement("div");
    this._inputBox.className = "jw9j-multilookup-inputbox";
    this._inputBox.id = "jw9j-inputbox";

    // Tags area (flex container with search input)
    this._tagsContainer = document.createElement("div");
    this._tagsContainer.style.cssText =
      "display:inline-flex;flex-wrap:wrap;gap:4px;flex:1;align-items:center;min-width:0";

    // Search input
    this._searchInput = document.createElement("input");
    this._searchInput.type = "text";
    this._searchInput.className = "jw9j-multilookup-search";
    this._searchInput.placeholder = this._placeholder;
    this._searchInput.setAttribute("aria-autocomplete", "list");
    this._searchInput.setAttribute("aria-owns", "jw9j-dropdown-list");
    this._searchInput.autocomplete = "off";
    this._searchInput.id = "jw9j-search-input";
    this._tagsContainer.appendChild(this._searchInput);

    // Action buttons
    const actionsDiv = document.createElement("div");
    actionsDiv.className = "jw9j-inputbox-actions";

    this._clearBtn = this._createIconBtn(this._createClearSVG(), "清除所有");
    this._clearBtn.id = "jw9j-clear-btn";
    this._clearBtn.style.display = "none";

    const chevronBtn = this._createIconBtn(this._createChevronSVG(), "展开");
    chevronBtn.id = "jw9j-chevron-btn";

    actionsDiv.appendChild(this._clearBtn);
    actionsDiv.appendChild(chevronBtn);

    this._inputBox.appendChild(this._tagsContainer);
    this._inputBox.appendChild(actionsDiv);

    // Dropdown panel
    this._dropdown = document.createElement("div");
    this._dropdown.className = "jw9j-dropdown";
    this._dropdown.id = "jw9j-dropdown-list";
    this._dropdown.setAttribute("role", "listbox");
    this._dropdown.setAttribute("aria-multiselectable", "true");

    root.appendChild(this._inputBox);
    root.appendChild(this._dropdown);
    this._container.appendChild(root);

    // Events
    this._searchInput.addEventListener(
      "input",
      this._onSearchInput.bind(this)
    );
    this._searchInput.addEventListener(
      "focus",
      this._onSearchFocus.bind(this)
    );
    this._inputBox.addEventListener("click", this._onInputBoxClick.bind(this));
    this._clearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._clearAll();
    });
    chevronBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._toggleDropdown();
    });
  }

  private _createIconBtn(svgEl: SVGSVGElement, title: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "jw9j-icon-btn";
    btn.title = title;
    btn.appendChild(svgEl);
    return btn;
  }

  private _createSVG(pathD: string): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "currentColor");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", pathD);
    svg.appendChild(path);
    return svg;
  }

  private _createClearSVG(): SVGSVGElement {
    return this._createSVG(
      "M4.646 4.646a.5.5 0 0 1 .708 0L8 7.293l2.646-2.647a.5.5 0 0 1 .708.708L8.707 8l2.647 2.646a.5.5 0 0 1-.708.708L8 8.707l-2.646 2.647a.5.5 0 0 1-.708-.708L7.293 8 4.646 5.354a.5.5 0 0 1 0-.708z"
    );
  }

  private _createChevronSVG(): SVGSVGElement {
    return this._createSVG(
      "M7.247 11.14 2.451 5.658C1.885 5.013 2.345 4 3.204 4h9.592a1 1 0 0 1 .753 1.659l-4.796 5.48a1 1 0 0 1-1.506 0z"
    );
  }

  // ========================
  // UI State
  // ========================

  private _setDisabled(disabled: boolean): void {
    if (disabled) {
      this._inputBox.classList.add("disabled");
      this._searchInput.disabled = true;
    } else {
      this._inputBox.classList.remove("disabled");
      this._searchInput.disabled = false;
    }
  }

  private _renderTags(): void {
    this._tagsContainer.querySelectorAll(".jw9j-tag").forEach((t) => t.remove());

    this._selectedItems.forEach((item) => {
      const tag = this._buildTag(item);
      this._tagsContainer.insertBefore(tag, this._searchInput);
    });

    this._clearBtn.style.display =
      this._selectedItems.length > 0 ? "" : "none";
    this._searchInput.placeholder =
      this._selectedItems.length > 0 ? "" : this._placeholder;
    this._updateCountBadge();
  }

  private _buildTag(item: LookupItem): HTMLElement {
    const tag = document.createElement("span");
    tag.className = "jw9j-tag";
    tag.dataset.id = item.id;

    const label = document.createElement("span");
    label.className = "jw9j-tag-label";
    label.textContent = item.displayName;
    label.title = `点击查看详情: ${item.displayName}`;
    label.addEventListener("click", (e) => {
      e.stopPropagation();
      this._context.navigation.openForm({
        entityName: item.entityType,
        entityId: item.id,
      });
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "jw9j-tag-remove";
    removeBtn.innerHTML = "&#x00D7;";
    removeBtn.title = `移除 ${item.displayName}`;
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._removeItem(item.id);
    });

    tag.appendChild(label);
    tag.appendChild(removeBtn);
    return tag;
  }

  private _updateCountBadge(): void {
    const chevronBtn = document.getElementById("jw9j-chevron-btn");
    if (!chevronBtn) return;
    let badge = chevronBtn.querySelector<HTMLElement>(".jw9j-count-badge");
    if (this._selectedItems.length > 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "jw9j-count-badge";
        chevronBtn.appendChild(badge);
      }
      badge.textContent = String(this._selectedItems.length);
    } else {
      badge?.remove();
    }
  }

  private _renderDropdown(): void {
    this._dropdown.innerHTML = "";
    this._keyboardIndex = -1;

    if (this._isLoading) {
      const status = document.createElement("div");
      status.className = "jw9j-dropdown-status";
      status.innerHTML = `
        <div class="jw9j-loading-dots">
          <span></span><span></span><span></span>
        </div>
        <span style="margin-left:8px">搜索中...</span>`;
      this._dropdown.appendChild(status);
      return;
    }

    if (this._dropdownItems.length === 0) {
      const status = document.createElement("div");
      status.className = "jw9j-dropdown-status";
      status.textContent = this._searchText ? "未找到匹配记录" : "输入关键词以搜索...";
      this._dropdown.appendChild(status);
      return;
    }

    // Select All header
    const allSelected = this._dropdownItems.every((i) =>
      this._isSelected(i.id)
    );
    const header = document.createElement("div");
    header.className = "jw9j-dropdown-header";
    header.appendChild(this._buildCheckboxEl(allSelected));

    const headerLabel = document.createElement("span");
    headerLabel.textContent = allSelected ? "取消全选" : "全选当前结果";
    header.appendChild(headerLabel);

    const countEl = document.createElement("span");
    countEl.style.cssText = "margin-left:auto;font-weight:normal";
    countEl.textContent = `共 ${this._dropdownItems.length} 条`;
    header.appendChild(countEl);

    header.addEventListener("click", () => this._toggleSelectAll());
    this._dropdown.appendChild(header);

    // Items
    this._dropdownItems.forEach((item) => {
      this._dropdown.appendChild(this._buildDropdownItem(item));
    });
  }

  private _buildDropdownItem(item: LookupItem): HTMLElement {
    const selected = this._isSelected(item.id);
    const row = document.createElement("div");
    row.className = "jw9j-dropdown-item" + (selected ? " selected" : "");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(selected));
    row.dataset.id = item.id;

    const cb = this._buildCheckboxEl(selected);
    const textEl = document.createElement("div");
    textEl.className = "jw9j-item-text";

    const primary = document.createElement("div");
    primary.className = "jw9j-item-primary";
    primary.textContent = item.displayName;
    primary.title = item.displayName;
    textEl.appendChild(primary);

    if (item.secondaryText) {
      const secondary = document.createElement("div");
      secondary.className = "jw9j-item-secondary";
      secondary.textContent = item.secondaryText;
      textEl.appendChild(secondary);
    }

    row.appendChild(cb);
    row.appendChild(textEl);

    row.addEventListener("click", () => this._toggleItem(item));
    row.addEventListener("mouseenter", () => {
      const items = Array.from(
        this._dropdown.querySelectorAll<HTMLElement>(".jw9j-dropdown-item")
      );
      this._setKeyboardIndex(items.indexOf(row));
    });

    return row;
  }

  private _buildCheckboxEl(checked: boolean): HTMLElement {
    const cb = document.createElement("div");
    cb.className = "jw9j-checkbox";
    if (checked) {
      cb.style.background = "var(--ml-primary)";
      cb.style.borderColor = "var(--ml-primary)";
    }
    const check = document.createElement("span");
    check.className = "jw9j-checkbox-check";
    check.textContent = "✓";
    check.style.display = checked ? "block" : "none";
    cb.appendChild(check);
    return cb;
  }

  // ========================
  // Dropdown Open/Close
  // ========================

  private _openDropdown(): void {
    if (this._isOpen) return;
    this._isOpen = true;
    this._dropdown.classList.add("is-open");
    this._inputBox.classList.add("focused");
    this._container
      .querySelector("[role=combobox]")
      ?.setAttribute("aria-expanded", "true");

    if (!this._searchText && this._dropdownItems.length === 0) {
      this._fetchItems("");
    } else {
      this._renderDropdown();
    }
  }

  private _closeDropdown(): void {
    if (!this._isOpen) return;
    this._isOpen = false;
    this._dropdown.classList.remove("is-open");
    this._inputBox.classList.remove("focused");
    this._container
      .querySelector("[role=combobox]")
      ?.setAttribute("aria-expanded", "false");
    this._keyboardIndex = -1;
  }

  private _toggleDropdown(): void {
    this._isOpen ? this._closeDropdown() : this._openDropdown();
  }

  // ========================
  // Selection Logic
  // ========================

  private _isSelected(id: string): boolean {
    return this._selectedItems.some((i) => i.id === id);
  }

  private _toggleItem(item: LookupItem): void {
    this._isSelected(item.id) ? this._removeItem(item.id) : this._addItem(item);
  }

  private _addItem(item: LookupItem): void {
    this._selectedItems.push(item);
    this._renderTags();
    this._renderDropdown();

    if (this._relationshipType !== "field" && this._currentEntityId) {
      this._associateRecord(item);
    }

    this._notifyOutputChanged();
  }

  private _removeItem(id: string): void {
    const item = this._selectedItems.find((i) => i.id === id);
    this._selectedItems = this._selectedItems.filter((i) => i.id !== id);
    this._renderTags();
    if (this._isOpen) this._renderDropdown();

    if (item && this._relationshipType !== "field" && this._currentEntityId) {
      this._disassociateRecord(item);
    }

    this._notifyOutputChanged();
  }

  private _clearAll(): void {
    this._selectedItems = [];
    this._renderTags();
    if (this._isOpen) this._renderDropdown();
    this._notifyOutputChanged();
    this._searchInput.focus();
  }

  private async _toggleSelectAll(): Promise<void> {
    const allVisibleSelected = this._dropdownItems.every((i) =>
      this._isSelected(i.id)
    );

    this._isLoading = true;
    this._renderDropdown();

    try {
      if (allVisibleSelected) {
        // Deselect all currently visible items
        const itemsToRemove = this._dropdownItems.filter((item) =>
          this._isSelected(item.id)
        );

        if (this._relationshipType !== "field" && this._currentEntityId) {
          // Parallel Batch Disassociate
          await Promise.all(
            itemsToRemove.map((item) => this._disassociateRecord(item, true))
          );
        }

        const removeIds = new Set(itemsToRemove.map((i) => i.id));
        this._selectedItems = this._selectedItems.filter(
          (i) => !removeIds.has(i.id)
        );
      } else {
        // Select all currently visible items
        const itemsToAdd = this._dropdownItems.filter(
          (item) => !this._isSelected(item.id)
        );

        if (this._relationshipType !== "field" && this._currentEntityId) {
          // Parallel Batch Associate
          await Promise.all(
            itemsToAdd.map((item) => this._associateRecord(item, true))
          );
        }

        this._selectedItems.push(...itemsToAdd);
      }

      this._showToast(
        allVisibleSelected ? "批量取消关联成功" : "批量关联成功",
        "success"
      );
    } catch (err) {
      console.error("[jw9j MultiLookup] Batch error:", err);
      this._showToast("部分记录操作失败，请检查网络", "error");
    } finally {
      this._isLoading = false;
      this._renderTags();
      this._renderDropdown();
      this._notifyOutputChanged();
    }
  }

  // ========================
  // Web API: Search / Fetch
  // ========================

  /**
   * Fetch lookup records using PCF WebApi (preferred — handles auth automatically for 21V)
   */
  private async _fetchItems(searchText: string): Promise<void> {
    if (!this._targetEntity || !this._searchField) {
      console.warn("[jw9j MultiLookup] targetEntity or searchField not configured");
      return;
    }

    this._isLoading = true;
    this._renderDropdown();

    try {
      const options = this._buildRetrieveOptions(searchText);
      const result = await this._context.webAPI.retrieveMultipleRecords(
        this._targetEntity,
        options,
        this._maxItems
      );
      this._dropdownItems = (
        result.entities as unknown as Record<string, unknown>[]
      ).map((r) => this._mapRecordToItem(r));
    } catch (err) {
      console.error("[jw9j MultiLookup] Fetch error:", err);
      this._dropdownItems = [];
      this._showToast("搜索失败，请检查配置", "error");
    } finally {
      this._isLoading = false;
      this._renderDropdown();
    }
  }

  private _buildRetrieveOptions(searchText: string): string {
    const select = [...new Set(this._displayFields)].join(",");
    let filter = "";
    if (searchText) {
      filter = `contains(${this._searchField},'${searchText.replace(/'/g, "''")}')`;
    }
    if (this._filterQuery) {
      filter = filter
        ? `(${filter}) and (${this._filterQuery})`
        : this._filterQuery;
    }
    let opts = `?$select=${select}&$orderby=${this._searchField} asc`;
    if (filter) opts += `&$filter=${filter}`;
    return opts;
  }

  private _mapRecordToItem(record: Record<string, unknown>): LookupItem {
    const idField = `${this._targetEntity}id`;
    const id = String(record[idField] ?? record["id"] ?? "").replace(
      /[{}]/g,
      ""
    );
    const primaryField = this._displayFields[0] ?? this._searchField;
    const displayName = String(record[primaryField] ?? "（无名称）");
    let secondaryText: string | undefined;
    if (this._displayFields.length > 1) {
      const parts = this._displayFields
        .slice(1)
        .map((f) => record[f])
        .filter((v) => v !== null && v !== undefined && v !== "")
        .map(String);
      if (parts.length) secondaryText = parts.join(" | ");
    }
    return { id, displayName, secondaryText, entityType: this._targetEntity };
  }

  // ========================
  // Relationship Operations (OData $ref)
  // ========================

  /**
   * Associate a record via N:N or 1:N relationship.
   *
   * 21V OData endpoint for N:N association:
   *   POST /api/data/v9.2/<currentEntitySet>(<id>)/<navProperty>/$ref
   *   Body: { "@odata.id": "/api/data/v9.2/<targetEntitySet>(<targetId>)" }
   *
   * PCF SDK WebApi type does not include associateRecord(), so we use fetch.
   * The same pattern works identically on 21V (.cn) and Global (.com).
   */
  private async _associateRecord(item: LookupItem, silent = false): Promise<void> {
    if (!this._relationshipName || !this._currentEntityId) return;

    try {
      if (this._relationshipType === "nn") {
        const currentSet = this._getEntitySetName(this._currentEntityType);
        const targetSet = this._getEntitySetName(item.entityType);
        const url = `${this._apiBaseUrl}/${currentSet}(${this._currentEntityId})/${this._relationshipName}/$ref`;

        const body = JSON.stringify({
          "@odata.id": `${this._apiBaseUrl}/${targetSet}(${item.id})`,
        });

        const resp = await dataverseFetch(url, { method: "POST", body });
        if (!resp.ok && resp.status !== 204) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        }
        if (!silent) this._showToast(`已关联: ${item.displayName}`, "success");
      } else if (this._relationshipType === "1n") {
        // For 1:N: update lookup field on the child record
        const targetSet = this._getEntitySetName(item.entityType);
        const currentSet = this._getEntitySetName(this._currentEntityType);
        const url = `${this._apiBaseUrl}/${targetSet}(${item.id})`;

        const body = JSON.stringify({
          [`${this._relationshipName}@odata.bind`]: `/${currentSet}(${this._currentEntityId})`,
        });

        const resp = await dataverseFetch(url, { method: "PATCH", body });
        if (!resp.ok && resp.status !== 204) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        }
        if (!silent) this._showToast(`已关联: ${item.displayName}`, "success");
      }
    } catch (err) {
      console.error("[jw9j MultiLookup] Associate error:", err);
      this._showToast(`关联失败: ${item.displayName}`, "error");
      // Rollback
      this._selectedItems = this._selectedItems.filter((i) => i.id !== item.id);
      this._renderTags();
    }
  }

  /**
   * Disassociate a record from N:N relationship.
   *
   * 21V OData endpoint:
   *   DELETE /api/data/v9.2/<currentEntitySet>(<id>)/<navProperty>(<targetId>)/$ref
   */
  private async _disassociateRecord(item: LookupItem, silent = false): Promise<void> {
    if (!this._relationshipName || !this._currentEntityId) return;

    try {
      if (this._relationshipType === "nn") {
        const currentSet = this._getEntitySetName(this._currentEntityType);
        const url = `${this._apiBaseUrl}/${currentSet}(${this._currentEntityId})/${this._relationshipName}(${item.id})/$ref`;

        const resp = await dataverseFetch(url, { method: "DELETE" });
        if (!resp.ok && resp.status !== 204) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        }
        if (!silent) this._showToast(`已取消关联: ${item.displayName}`, "success");
      } else if (this._relationshipType === "1n") {
        // Clear the lookup field on the child record (set to null)
        const targetSet = this._getEntitySetName(item.entityType);
        const url = `${this._apiBaseUrl}/${targetSet}(${item.id})/${this._relationshipName}/$ref`;

        const resp = await dataverseFetch(url, { method: "DELETE" });
        if (!resp.ok && resp.status !== 204) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        }
        if (!silent) this._showToast(`已取消关联: ${item.displayName}`, "success");
      }
    } catch (err) {
      console.error("[jw9j MultiLookup] Disassociate error:", err);
      this._showToast(`取消关联失败: ${item.displayName}`, "error");
      // Rollback
      this._selectedItems.push(item);
      this._renderTags();
    }
  }

  // ========================
  // Initial Load
  // ========================

  private async _loadInitialSelectedItems(): Promise<void> {
    const boundValue = this._context.parameters.boundField.raw;

    if (
      this._relationshipType !== "field" &&
      this._currentEntityId &&
      this._relationshipName
    ) {
      await this._loadFromRelationship();
    } else if (
      boundValue &&
      typeof boundValue === "string" &&
      boundValue.trim()
    ) {
      await this._loadFromIds(
        boundValue
          .split(",")
          .map((id: string) => id.trim())
          .filter(Boolean)
      );
    }
  }

  /**
   * Load existing associated records from the relationship.
   *
   * For N:N: GET /api/data/v9.2/<currentEntitySet>(<id>)/<navProperty>?$select=...
   */
  private async _loadFromRelationship(): Promise<void> {
    if (
      !this._currentEntityId ||
      !this._targetEntity ||
      !this._displayFields.length
    )
      return;

    try {
      if (this._relationshipType === "nn") {
        const entitySet = this._getEntitySetName(this._currentEntityType);
        const selectFields = [...new Set(this._displayFields)].join(",");
        const url = `${this._apiBaseUrl}/${entitySet}(${this._currentEntityId})/${this._relationshipName}?$select=${selectFields}&$top=${this._maxItems}`;

        const resp = await dataverseFetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data: ODataResponse = await resp.json();
        this._selectedItems = data.value.map((r) => this._mapRecordToItem(r));
      } else if (this._relationshipType === "1n") {
        // For 1:N: fetch child records where FK = currentEntityId
        // Filter pattern depends on the FK field name; use relationship name as hint
        const result = await this._context.webAPI.retrieveMultipleRecords(
          this._targetEntity,
          `?$select=${this._displayFields.join(",")}&$filter=_${this._relationshipName}_value eq ${this._currentEntityId}&$top=${this._maxItems}`
        );
        this._selectedItems = (
          result.entities as unknown as Record<string, unknown>[]
        ).map((r) => this._mapRecordToItem(r));
      }

      this._renderTags();
    } catch (err) {
      console.error("[jw9j MultiLookup] Load from relationship error:", err);
    }
  }

  private async _loadFromIds(ids: string[]): Promise<void> {
    if (!ids.length || !this._targetEntity || !this._displayFields.length)
      return;

    try {
      const idField = `${this._targetEntity}id`;
      const idFilter = ids
        .map((id: string) => `${idField} eq ${id}`)
        .join(" or ");
      const result = await this._context.webAPI.retrieveMultipleRecords(
        this._targetEntity,
        `?$select=${this._displayFields.join(",")}&$filter=${idFilter}&$top=${ids.length}`
      );
      this._selectedItems = (
        result.entities as unknown as Record<string, unknown>[]
      ).map((r) => this._mapRecordToItem(r));
      this._renderTags();
    } catch (err) {
      console.error("[jw9j MultiLookup] Load from IDs error:", err);
    }
  }

  // ========================
  // Entity Set Name Helper
  // ========================

  /**
   * Gets the OData entity set name (collection name) for a given logical name.
   * These are the same on 21V as on Global environments.
   */
  private _getEntitySetName(logicalName: string): string {
    const special: Record<string, string> = {
      account: "accounts",
      contact: "contacts",
      lead: "leads",
      opportunity: "opportunities",
      incident: "incidents",
      systemuser: "systemusers",
      team: "teams",
      businessunit: "businessunits",
      product: "products",
      pricelevel: "pricelevels",
      invoice: "invoices",
      quote: "quotes",
      salesorder: "salesorders",
      campaign: "campaigns",
      task: "tasks",
      phonecall: "phonecalls",
      appointment: "appointments",
      territory: "territories",
      sharepointdocumentlocation: "sharepointdocumentlocations",
      sharepointsite: "sharepointsites",
    };
    if (special[logicalName]) return special[logicalName];
    if (logicalName.endsWith("y"))
      return logicalName.slice(0, -1) + "ies";
    if (
      logicalName.endsWith("s") ||
      logicalName.endsWith("x") ||
      logicalName.endsWith("z")
    )
      return logicalName + "es";
    return logicalName + "s";
  }

  // ========================
  // Event Handlers
  // ========================

  private _onInputBoxClick(e: MouseEvent): void {
    if ((e.target as HTMLElement).closest(".jw9j-tag-remove")) return;
    if ((e.target as HTMLElement).closest(".jw9j-icon-btn")) return;
    this._searchInput.focus();
    this._openDropdown();
  }

  private _onSearchFocus(): void {
    this._openDropdown();
  }

  private _onSearchInput(): void {
    const text = this._searchInput.value.trim();
    this._searchText = text;
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._fetchItems(text);
    }, SEARCH_DEBOUNCE_MS);
  }

  private _onDocumentClick(e: MouseEvent): void {
    if (!this._container.contains(e.target as Node)) {
      this._closeDropdown();
    }
  }

  private _onDocumentKeydown(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    const items = Array.from(
      this._dropdown.querySelectorAll<HTMLElement>(".jw9j-dropdown-item")
    );

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        this._setKeyboardIndex(Math.min(this._keyboardIndex + 1, items.length - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        this._setKeyboardIndex(Math.max(this._keyboardIndex - 1, 0));
        break;
      case "Enter":
        e.preventDefault();
        if (this._keyboardIndex >= 0 && items[this._keyboardIndex]) {
          const id = items[this._keyboardIndex].dataset.id ?? "";
          const item = this._dropdownItems.find((i) => i.id === id);
          if (item) this._toggleItem(item);
        }
        break;
      case "Escape":
        this._closeDropdown();
        this._searchInput.blur();
        break;
      case "Backspace":
        if (!this._searchInput.value && this._selectedItems.length > 0) {
          const last = this._selectedItems[this._selectedItems.length - 1];
          this._removeItem(last.id);
        }
        break;
    }
  }

  private _setKeyboardIndex(idx: number): void {
    const items = Array.from(
      this._dropdown.querySelectorAll<HTMLElement>(".jw9j-dropdown-item")
    );
    items.forEach((el) => el.classList.remove("keyboard-focused"));
    this._keyboardIndex = idx;
    if (idx >= 0 && items[idx]) {
      items[idx].classList.add("keyboard-focused");
      items[idx].scrollIntoView({ block: "nearest" });
    }
  }

  // ========================
  // Toast Notifications
  // ========================

  private _toastTimeout: ReturnType<typeof setTimeout> | null = null;

  private _showToast(
    message: string,
    type: "success" | "error" | "warning" = "success"
  ): void {
    document.querySelector(".jw9j-toast")?.remove();
    if (this._toastTimeout) clearTimeout(this._toastTimeout);

    const toast = document.createElement("div");
    toast.className = `jw9j-toast ${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);

    this._toastTimeout = setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transition = "opacity 0.3s";
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }
}
