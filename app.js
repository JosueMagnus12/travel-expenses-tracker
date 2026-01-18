/**
 * Travel Expense Tracker - Main Application
 * 
 * A framework-free SPA for tracking travel expenses with multi-currency support.
 * Uses localStorage for persistence and Frankfurter API for currency data.
 */

// =============================================================================
// CONSTANTS
// =============================================================================

const STORAGE_KEYS = {
  BUDGET: 'ls:budget:v1',
  EXPENSES: 'ls:expenses:v1',
  CURRENCIES: 'ls:currencies:v1'
};

const API_BASE = 'https://api.frankfurter.dev/v1';

// =============================================================================
// STATE
// =============================================================================

/**
 * Application state - single source of truth
 * currencies: Record<string, string> | null - ISO code to name mapping
 * budget: Budget | null
 * expenses: Expense[]
 * currenciesLoaded: boolean - indicates if currencies are available
 * modalMode: null | 'create-budget' | 'edit-budget' | 'create-expense' | 'edit-expense'
 * editingExpenseId: string | null - ID of expense being edited
 */
const state = {
  currencies: null,
  budget: null,
  expenses: [],
  currenciesLoaded: false,
  modalMode: null,
  editingExpenseId: null
};

// =============================================================================
// STORAGE HELPERS
// =============================================================================

/**
 * Safely parse JSON from localStorage
 * @param {string} key - Storage key
 * @returns {any} Parsed value or null if invalid/missing
 */
function safeParseJSON(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    return JSON.parse(raw);
  } catch (e) {
    // Corrupted data - return null to trigger reset
    console.warn(`Corrupted localStorage entry for ${key}, resetting.`);
    return null;
  }
}

/**
 * Load currencies from localStorage
 * @returns {Record<string, string> | null}
 */
function loadCurrencies() {
  const data = safeParseJSON(STORAGE_KEYS.CURRENCIES);
  // Validate it's an object with string values
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data;
  }
  return null;
}

/**
 * Save currencies to localStorage
 * @param {Record<string, string>} currencies
 */
function saveCurrencies(currencies) {
  localStorage.setItem(STORAGE_KEYS.CURRENCIES, JSON.stringify(currencies));
}

/**
 * Load budget from localStorage
 * @returns {Budget | null}
 */
function loadBudget() {
  const data = safeParseJSON(STORAGE_KEYS.BUDGET);
  // Basic validation
  if (data && typeof data.limit === 'number' && typeof data.budget_currency === 'string') {
    return data;
  }
  // Corrupted - clear it
  if (data !== null) {
    localStorage.removeItem(STORAGE_KEYS.BUDGET);
  }
  return null;
}

/**
 * Save budget to localStorage
 * @param {Budget} budget
 */
function saveBudget(budget) {
  localStorage.setItem(STORAGE_KEYS.BUDGET, JSON.stringify(budget));
}

/**
 * Load expenses from localStorage
 * @returns {Expense[]}
 */
function loadExpenses() {
  const data = safeParseJSON(STORAGE_KEYS.EXPENSES);
  if (Array.isArray(data)) {
    // Filter out any corrupted entries
    return data.filter(e => 
      e && typeof e.id === 'string' && 
      typeof e.amount === 'number' && 
      typeof e.currency === 'string'
    );
  }
  // Corrupted - clear it
  if (data !== null) {
    localStorage.removeItem(STORAGE_KEYS.EXPENSES);
  }
  return [];
}

/**
 * Save expenses to localStorage
 * @param {Expense[]} expenses
 */
function saveExpenses(expenses) {
  localStorage.setItem(STORAGE_KEYS.EXPENSES, JSON.stringify(expenses));
}

// =============================================================================
// API HELPERS
// =============================================================================

/**
 * Fetch available currencies from Frankfurter API
 * @returns {Promise<Record<string, string>>}
 * @throws {Error} if fetch fails
 */
async function fetchCurrencies() {
  const response = await fetch(`${API_BASE}/currencies`);
  if (!response.ok) {
    throw new Error(`Error al obtener monedas: ${response.status}`);
  }
  return response.json();
}

/**
 * Fetch exchange rates for a base currency
 * @param {string} baseCurrency - ISO 4217 currency code
 * @returns {Promise<{base: string, date: string, rates: Record<string, number>}>}
 * @throws {Error} if fetch fails
 */
async function fetchRates(baseCurrency) {
  const response = await fetch(`${API_BASE}/latest?base=${baseCurrency}`);
  if (!response.ok) {
    throw new Error(`Error al obtener tasas de cambio: ${response.status}`);
  }
  return response.json();
}

// =============================================================================
// BUSINESS LOGIC HELPERS
// =============================================================================

/**
 * Convert an amount to budget currency using stored rates
 * 
 * Rate interpretation: rates[c] = 1 budget_currency in c
 * Conversion: converted_amount = amount / rates[expense.currency]
 * 
 * @param {number} amount - Original amount
 * @param {string} expenseCurrency - Currency of the expense
 * @param {Budget} budget - Budget containing rates
 * @returns {{success: boolean, value?: number, error?: string}}
 */
function convertToBudgetCurrency(amount, expenseCurrency, budget) {
  // Same currency - no conversion needed
  if (expenseCurrency === budget.budget_currency) {
    return { success: true, value: amount };
  }
  
  // Check if rate exists
  const rate = budget.rates?.[expenseCurrency];
  if (rate === undefined || rate === null) {
    return { 
      success: false, 
      error: `No hay tasa de cambio para ${expenseCurrency}. Actualiza las tasas de cambio.`
    };
  }
  
  if (rate <= 0) {
    return { 
      success: false, 
      error: `Tasa de cambio inválida para ${expenseCurrency}.`
    };
  }
  
  // Convert: amount / rate gives us the value in budget currency
  return { success: true, value: amount / rate };
}

/**
 * Recompute total spent amount from expenses
 * @param {Expense[]} expenses
 * @returns {number}
 */
function recomputeSpentAmount(expenses) {
  return expenses.reduce((sum, exp) => sum + (exp.converted_amount || 0), 0);
}

/**
 * Compute breakdown of expenses by original currency
 * @param {Expense[]} expenses
 * @returns {Record<string, number>} currency code -> total original amount
 */
function computeBreakdownByCurrency(expenses) {
  const breakdown = {};
  for (const exp of expenses) {
    if (!breakdown[exp.currency]) {
      breakdown[exp.currency] = 0;
    }
    breakdown[exp.currency] += exp.amount;
  }
  return breakdown;
}

/**
 * Group expenses by date (derived from created_at)
 * @param {Expense[]} expenses
 * @returns {Array<{date: string, expenses: Expense[]}>} Sorted by date descending
 */
function groupExpensesByDate(expenses) {
  const groups = {};
  
  for (const exp of expenses) {
    // Extract local date from ISO datetime
    const dateKey = exp.created_at.split('T')[0];
    if (!groups[dateKey]) {
      groups[dateKey] = [];
    }
    groups[dateKey].push(exp);
  }
  
  // Sort expenses within each group by created_at descending
  for (const dateKey of Object.keys(groups)) {
    groups[dateKey].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }
  
  // Convert to array and sort by date descending
  return Object.entries(groups)
    .map(([date, expenses]) => ({ date, expenses }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Generate a unique ID
 * Falls back to timestamp + random if crypto.randomUUID is not available
 * @returns {string}
 */
function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  // Fallback for older browsers
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Format a monetary value for display
 * Uses period for decimals and comma for thousands (e.g., 2,000.00)
 * @param {number} amount
 * @param {string} currency - ISO 4217 code
 * @returns {string}
 */
function formatMoney(amount, currency) {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency
    }).format(amount);
  } catch (e) {
    // Fallback if currency is not recognized
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/**
 * Format a date for display (e.g., "17 DE ENERO DE 2026")
 * @param {string} isoDate - Date in YYYY-MM-DD format
 * @returns {string}
 */
function formatDate(isoDate) {
  try {
    const date = new Date(isoDate + 'T00:00:00');
    const formatted = new Intl.DateTimeFormat('es-ES', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(date);
    return formatted.toUpperCase();
  } catch (e) {
    return isoDate;
  }
}

/**
 * Format datetime for display (12-hour format)
 * @param {string} isoDatetime
 * @returns {string}
 */
function formatDateTime(isoDatetime) {
  try {
    const date = new Date(isoDatetime);
    let hours = date.getHours();
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12; // 0 becomes 12
    return `${hours}:${minutes} ${ampm}`;
  } catch (e) {
    return '';
  }
}

// =============================================================================
// UI HELPERS
// =============================================================================

/**
 * Show a global notice message
 * @param {string} message
 * @param {'success' | 'error' | 'warning'} type
 * @param {number} duration - Auto-hide duration in ms (0 = no auto-hide)
 */
function showNotice(message, type = 'success', duration = 4000) {
  const notice = document.getElementById('global-notice');
  notice.textContent = message;
  notice.className = `notice ${type}`;
  notice.classList.remove('hidden');
  
  if (duration > 0) {
    setTimeout(() => {
      notice.classList.add('hidden');
    }, duration);
  }
}

/**
 * Hide the global notice
 */
function hideNotice() {
  document.getElementById('global-notice').classList.add('hidden');
}

/**
 * Show inline error on a field
 * @param {string} elementId - ID of the error span
 * @param {string} message
 */
function showInlineError(elementId, message) {
  const el = document.getElementById(elementId);
  if (el) {
    el.textContent = message;
  }
}

/**
 * Clear all inline errors in an element
 * @param {HTMLElement} container
 */
function clearInlineErrors(container) {
  container.querySelectorAll('.inline-error').forEach(el => {
    el.textContent = '';
  });
}

/**
 * Populate a select element with currency options
 * @param {HTMLSelectElement} select
 * @param {Record<string, string>} currencies
 * @param {string} selectedValue
 */
function populateCurrencySelect(select, currencies, selectedValue = '') {
  // Keep the first placeholder option
  const placeholder = select.querySelector('option[value=""]');
  select.innerHTML = '';
  if (placeholder) {
    select.appendChild(placeholder);
  } else {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Seleccionar moneda...';
    select.appendChild(opt);
  }
  
  // Sort currencies by code
  const sortedCodes = Object.keys(currencies).sort();
  
  for (const code of sortedCodes) {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = `${code} - ${currencies[code]}`;
    if (code === selectedValue) {
      opt.selected = true;
    }
    select.appendChild(opt);
  }
}

/**
 * Show blocking error overlay
 */
function showBlockingError() {
  document.getElementById('blocking-error').classList.remove('hidden');
  document.getElementById('main-content').classList.add('hidden');
}

/**
 * Hide blocking error overlay
 */
function hideBlockingError() {
  document.getElementById('blocking-error').classList.add('hidden');
  document.getElementById('main-content').classList.remove('hidden');
}

// =============================================================================
// MODAL HELPERS
// =============================================================================

/**
 * Show the modal with specified content
 * @param {string} title - Modal title
 * @param {string} templateId - ID of the template to clone
 */
function showModal(title, templateId) {
  const overlay = document.getElementById('modal-overlay');
  const titleEl = document.getElementById('modal-title');
  const bodyEl = document.getElementById('modal-body');
  
  // Set title
  titleEl.textContent = title;
  
  // Clone template content into modal body
  const template = document.getElementById(templateId);
  bodyEl.innerHTML = '';
  bodyEl.appendChild(template.content.cloneNode(true));
  
  // Attach click handler to submit button
  const submitBtn = bodyEl.querySelector('button[type="submit"]');
  if (submitBtn) {
    submitBtn.addEventListener('click', function(e) {
      e.preventDefault();
      const form = bodyEl.querySelector('form');
      handleModalFormSubmit(form);
    });
  }
  
  // Attach delete button handler (for expense edit form)
  const deleteBtn = bodyEl.querySelector('[data-action="delete-expense"]');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', function() {
      if (state.editingExpenseId) {
        showDeleteConfirmation();
      }
    });
  }
  
  // Populate currency select if present
  const currencySelect = bodyEl.querySelector('select[name="currency"]');
  if (currencySelect && state.currenciesLoaded) {
    populateCurrencySelect(currencySelect, state.currencies, '');
  }
  
  // Show modal
  overlay.classList.remove('hidden');
  
  // Focus first input
  const firstInput = bodyEl.querySelector('input, select');
  if (firstInput) {
    setTimeout(() => firstInput.focus(), 100);
  }
}

/**
 * Hide the modal
 */
function hideModal() {
  const overlay = document.getElementById('modal-overlay');
  overlay.classList.add('hidden');
  
  // Clear modal body
  document.getElementById('modal-body').innerHTML = '';
  
  // Reset state
  state.modalMode = null;
  state.editingExpenseId = null;
}

/**
 * Get the current form inside the modal
 * @returns {HTMLFormElement | null}
 */
function getModalForm() {
  return document.getElementById('modal-body').querySelector('form');
}

// =============================================================================
// RENDER FUNCTIONS
// =============================================================================

/**
 * Render the budget section based on current state
 */
function renderBudgetSection() {
  const noBudget = document.getElementById('no-budget');
  const summary = document.getElementById('budget-summary');
  const createBtn = document.getElementById('create-budget-btn');
  const editBtn = document.getElementById('edit-budget-btn');
  
  // Enable/disable create button based on currencies
  if (createBtn) {
    createBtn.disabled = !state.currenciesLoaded;
  }
  
  if (!state.budget) {
    // Show no budget state
    noBudget.classList.remove('hidden');
    summary.classList.add('hidden');
    if (editBtn) editBtn.classList.add('hidden');
  } else {
    // Show summary
    noBudget.classList.add('hidden');
    summary.classList.remove('hidden');
    if (editBtn) editBtn.classList.remove('hidden');
    
    // Update progress bar
    const { limit, budget_currency, spent_amount } = state.budget;
    const remaining = limit - spent_amount;
    const isOverBudget = remaining < 0;
    const percentage = Math.min((spent_amount / limit) * 100, 100);
    
    // Spent amount (main display)
    const spentEl = document.getElementById('budget-spent-display');
    spentEl.textContent = formatMoney(spent_amount, budget_currency);
    spentEl.classList.toggle('over-budget', isOverBudget);
    
    // Limit (secondary display)
    document.getElementById('budget-limit-display').textContent = 
      `de ${formatMoney(limit, budget_currency)}`;
    
    // Progress bar fill
    const progressFill = document.getElementById('budget-progress-fill');
    progressFill.style.width = `${percentage}%`;
    progressFill.classList.toggle('over-budget', isOverBudget);
    
    // Remaining text
    const remainingEl = document.getElementById('budget-remaining-display');
    if (isOverBudget) {
      remainingEl.textContent = `Excedido por ${formatMoney(Math.abs(remaining), budget_currency)}`;
      remainingEl.classList.add('over-budget');
    } else {
      remainingEl.textContent = `${formatMoney(remaining, budget_currency)} disponible`;
      remainingEl.classList.remove('over-budget');
    }
    
    // Render breakdown
    renderBreakdown();
  }
}

/**
 * Render the breakdown by currency with proportional bars
 */
function renderBreakdown() {
  const container = document.getElementById('breakdown-list');
  const breakdown = computeBreakdownByCurrency(state.expenses);
  const entries = Object.entries(breakdown);
  
  if (entries.length === 0) {
    container.innerHTML = '<p class="breakdown-empty">Sin gastos registrados</p>';
    return;
  }
  
  // Convert amounts to budget currency for proper comparison
  const entriesWithConverted = entries.map(([currency, total]) => {
    const conversion = convertToBudgetCurrency(total, currency, state.budget);
    return {
      currency,
      originalAmount: total,
      convertedAmount: conversion.success ? conversion.value : 0
    };
  });
  
  // Sort by converted amount descending (greatest to least)
  entriesWithConverted.sort((a, b) => b.convertedAmount - a.convertedAmount);
  
  // Calculate max for proportional bars (use total spent as reference)
  const totalSpent = state.budget?.spent_amount || 0;
  
  const budgetCurrency = state.budget?.budget_currency || 'USD';
  
  container.innerHTML = entriesWithConverted.map(({ currency, originalAmount, convertedAmount }) => {
    // Calculate percentage relative to total spent
    const percentage = totalSpent > 0 ? (convertedAmount / totalSpent) * 100 : 0;
    const showConversion = currency !== budgetCurrency;
    
    return `
      <div class="breakdown-item">
        <div class="breakdown-item-header">
          <span class="breakdown-converted">${formatMoney(convertedAmount, budgetCurrency)}</span>
          <span class="breakdown-original">${showConversion ? `(${formatMoney(originalAmount, currency)})` : ''}</span>
        </div>
        <div class="breakdown-bar">
          <div class="breakdown-bar-fill" style="width: ${percentage}%"></div>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Render the expenses section
 */
function renderExpensesSection() {
  const container = document.getElementById('expenses-list');
  const addBtn = document.getElementById('add-expense-btn');
  const noExpenses = document.getElementById('no-expenses');
  
  // Enable/disable add button based on budget existence
  addBtn.disabled = !state.budget || !state.currenciesLoaded;
  
  if (state.expenses.length === 0) {
    // Clear any existing expense items
    container.querySelectorAll('.date-group').forEach(el => el.remove());
    noExpenses.classList.remove('hidden');
    return;
  }
  
  noExpenses.classList.add('hidden');
  
  // Group expenses by date
  const groups = groupExpensesByDate(state.expenses);
  const budgetCurrency = state.budget?.budget_currency || 'EUR';
  
  // Build HTML
  const html = groups.map(group => {
    // Calculate group total (sum of converted amounts)
    const groupTotal = group.expenses.reduce((sum, exp) => sum + (exp.converted_amount || 0), 0);
    
    return `
      <div class="date-group">
        <div class="date-header">
          <span class="date-header-date">${formatDate(group.date)}</span>
          <span class="date-header-total">${formatMoney(groupTotal, budgetCurrency)}</span>
        </div>
        ${group.expenses.map(exp => renderExpenseItem(exp)).join('')}
      </div>
    `;
  }).join('');
  
  // Replace content
  container.querySelectorAll('.date-group').forEach(el => el.remove());
  container.insertAdjacentHTML('beforeend', html);
}

/**
 * Render a single expense item
 * @param {Expense} expense
 * @returns {string} HTML string
 */
function renderExpenseItem(expense) {
  const { id, label, amount, currency, converted_amount, created_at } = expense;
  const budgetCurrency = state.budget?.budget_currency || currency;
  
  return `
    <div class="expense-item clickable" data-id="${id}" data-action="edit-expense" role="button" tabindex="0">
      <div class="expense-content">
        <div class="expense-info">
          <div class="expense-label">${escapeHtml(label)}</div>
          <div class="expense-amounts">
            <span class="expense-converted">${formatMoney(converted_amount, budgetCurrency)}</span>
            ${currency !== budgetCurrency ? 
              `<span class="expense-original">(${formatMoney(amount, currency)})</span>` : 
              ''
            }
          </div>
          <div class="expense-time">${formatDateTime(created_at)}</div>
        </div>
        <div class="expense-chevron">›</div>
      </div>
    </div>
  `;
}

/**
 * Escape HTML to prevent XSS
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Render the global rates info
 */
function renderRatesInfo() {
  const ratesInfoEl = document.getElementById('rates-info');
  
  if (!state.budget || !state.budget.rates_fetched_at) {
    ratesInfoEl.classList.add('hidden');
    return;
  }
  
  const date = new Date(state.budget.rates_fetched_at);
  
  // Format date part
  const datePart = new Intl.DateTimeFormat('es-ES', {
    dateStyle: 'medium'
  }).format(date);
  
  // Format time in 12-hour format
  const timePart = formatDateTime(state.budget.rates_fetched_at);
  
  ratesInfoEl.textContent = `Tasas de cambio actualizadas: ${datePart}, ${timePart}`;
  ratesInfoEl.classList.remove('hidden');
}

/**
 * Main render function - updates all UI
 */
function render() {
  renderRatesInfo();
  renderBudgetSection();
  renderExpensesSection();
}

// =============================================================================
// EVENT HANDLERS - BUDGET
// =============================================================================

/**
 * Handle create budget button click - show modal
 */
function handleCreateBudgetClick() {
  state.modalMode = 'create-budget';
  showModal('Crear Presupuesto', 'budget-form-template');
  
  // Populate currency select
  const currencySelect = document.getElementById('budget-currency');
  if (currencySelect && state.currenciesLoaded) {
    populateCurrencySelect(currencySelect, state.currencies, '');
  }
}

/**
 * Handle edit budget button click - show modal
 */
function handleEditBudgetClick() {
  state.modalMode = 'edit-budget';
  showModal('Editar Presupuesto', 'budget-form-template');
  
  // Pre-fill form with current budget values
  const limitInput = document.getElementById('budget-limit');
  const currencySelect = document.getElementById('budget-currency');
  
  if (limitInput) {
    limitInput.value = state.budget.limit;
  }
  
  if (currencySelect && state.currenciesLoaded) {
    populateCurrencySelect(currencySelect, state.currencies, state.budget.budget_currency);
  }
}

/**
 * Handle budget form submission (create or edit)
 * @param {HTMLFormElement} form
 */
async function handleBudgetFormSubmit(form) {
  clearInlineErrors(form);
  
  const limitInput = document.getElementById('budget-limit');
  const currencySelect = document.getElementById('budget-currency');
  
  const limit = parseFloat(limitInput.value);
  const currency = currencySelect.value;
  
  // Validation
  if (isNaN(limit) || limit < 0.01) {
    showInlineError('budget-limit-error', 'Ingresa un límite válido (mínimo 0.01)');
    return;
  }
  
  if (!currency) {
    showInlineError('budget-currency-error', 'Selecciona una moneda');
    return;
  }
  
  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.classList.add('loading');
  
  try {
    const isEdit = state.modalMode === 'edit-budget';
    const currencyChanged = isEdit && currency !== state.budget.budget_currency;
    
    // Fetch rates if creating new or currency changed
    if (!isEdit || currencyChanged) {
      const ratesData = await fetchRates(currency);
      
      if (isEdit) {
        // Update budget with new rates
        state.budget.rates = ratesData.rates;
        state.budget.rates_fetched_at = new Date().toISOString();
        state.budget.budget_currency = currency;
        
        // Recompute converted_amount for all expenses
        for (const expense of state.expenses) {
          const conversion = convertToBudgetCurrency(
            expense.amount,
            expense.currency,
            state.budget
          );
          if (conversion.success) {
            expense.converted_amount = conversion.value;
            expense.updated_at = new Date().toISOString();
          }
        }
        
        // Persist expenses
        saveExpenses(state.expenses);
      } else {
        // Create new budget
        state.budget = {
          limit: limit,
          budget_currency: currency,
          rates: ratesData.rates,
          rates_fetched_at: new Date().toISOString(),
          spent_amount: 0
        };
      }
    }
    
    // Update limit
    state.budget.limit = limit;
    
    // Recompute spent
    state.budget.spent_amount = recomputeSpentAmount(state.expenses);
    
    // Persist budget
    saveBudget(state.budget);
    
    hideModal();
    showNotice(isEdit ? 'Presupuesto actualizado exitosamente' : 'Presupuesto creado exitosamente', 'success');
    render();
    
  } catch (error) {
    console.error('Error fetching rates:', error);
    showInlineError('budget-form-error', 
      'No se pudieron obtener las tasas de cambio. Verifica tu conexión e intenta de nuevo.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.classList.remove('loading');
  }
}

/**
 * Check if exchange rates need updating (more than 24 hours old)
 * @returns {boolean}
 */
function ratesNeedUpdate() {
  if (!state.budget || !state.budget.rates_fetched_at) {
    return false; // No budget or no rates yet
  }
  
  const lastUpdate = new Date(state.budget.rates_fetched_at);
  const now = new Date();
  const hoursSinceUpdate = (now - lastUpdate) / (1000 * 60 * 60);
  
  return hoursSinceUpdate >= 24;
}

/**
 * Opportunistically refresh exchange rates in background
 * Only updates if 24 hours have passed since last update
 */
async function maybeRefreshRates() {
  console.log('Checking if rates need update...');
  
  if (!ratesNeedUpdate()) {
    const lastUpdate = state.budget?.rates_fetched_at;
    if (lastUpdate) {
      const hoursSince = ((new Date() - new Date(lastUpdate)) / (1000 * 60 * 60)).toFixed(1);
      console.log(`Rates are fresh (${hoursSince}h old, need 24h to refresh)`);
    }
    return;
  }
  
  console.log('Rates are stale (>24h), refreshing in background...');
  
  try {
    const ratesData = await fetchRates(state.budget.budget_currency);
    
    state.budget.rates = ratesData.rates;
    state.budget.rates_fetched_at = new Date().toISOString();
    
    // Per spec: Do NOT recompute historical expenses automatically
    saveBudget(state.budget);
    
    console.log('Rates refreshed successfully');
    render(); // Update the "rates updated at" display
    
  } catch (error) {
    // Silent failure - keep existing rates
    console.warn('Background rates refresh failed, keeping existing rates:', error);
  }
}

// =============================================================================
// EVENT HANDLERS - EXPENSES
// =============================================================================

/**
 * Handle add expense button click - show modal
 */
function handleAddExpenseClick() {
  state.modalMode = 'create-expense';
  state.editingExpenseId = null;
  showModal('Agregar Gasto', 'expense-form-template');
  
  // Default to budget currency
  const currencySelect = document.getElementById('expense-currency');
  if (currencySelect && state.currenciesLoaded && state.budget) {
    populateCurrencySelect(currencySelect, state.currencies, state.budget.budget_currency);
  }
}

/**
 * Handle expense edit click - show modal
 * @param {string} expenseId
 */
function handleEditExpenseClick(expenseId) {
  const expense = state.expenses.find(e => e.id === expenseId);
  if (!expense) return;
  
  state.modalMode = 'edit-expense';
  state.editingExpenseId = expenseId;
  showModal('Editar Gasto', 'expense-form-template');
  
  // Fill form with expense data
  const idInput = document.getElementById('expense-id');
  const labelInput = document.getElementById('expense-label');
  const amountInput = document.getElementById('expense-amount');
  const currencySelect = document.getElementById('expense-currency');
  
  if (idInput) idInput.value = expense.id;
  if (labelInput) labelInput.value = expense.label;
  if (amountInput) amountInput.value = expense.amount;
  
  if (currencySelect && state.currenciesLoaded) {
    populateCurrencySelect(currencySelect, state.currencies, expense.currency);
  }
  
  // Show delete section for edit mode
  const deleteSection = document.getElementById('expense-delete-section');
  if (deleteSection) {
    deleteSection.classList.remove('hidden');
  }
}

/**
 * Handle expense form submission (add or edit)
 * @param {HTMLFormElement} form
 */
async function handleExpenseFormSubmit(form) {
  clearInlineErrors(form);
  
  const idInput = document.getElementById('expense-id');
  const labelInput = document.getElementById('expense-label');
  const amountInput = document.getElementById('expense-amount');
  const currencySelect = document.getElementById('expense-currency');
  
  const id = idInput?.value || '';
  const label = labelInput.value.trim();
  const amount = parseFloat(amountInput.value);
  const currency = currencySelect.value;
  
  // Validation
  let hasErrors = false;
  
  if (!label) {
    showInlineError('expense-label-error', 'La descripción es requerida');
    hasErrors = true;
  }
  
  if (isNaN(amount) || amount < 0.01) {
    showInlineError('expense-amount-error', 'Ingresa un monto válido (mínimo 0.01)');
    hasErrors = true;
  }
  
  if (!currency) {
    showInlineError('expense-currency-error', 'Selecciona una moneda');
    hasErrors = true;
  }
  
  if (hasErrors) return;
  
  // Convert to budget currency
  const conversion = convertToBudgetCurrency(amount, currency, state.budget);
  
  if (!conversion.success) {
    showInlineError('expense-form-error', conversion.error);
    return;
  }
  
  const now = new Date().toISOString();
  const isEdit = state.modalMode === 'edit-expense' && id;
  
  if (isEdit) {
    // Edit existing expense
    const expense = state.expenses.find(e => e.id === id);
    if (expense) {
      expense.label = label;
      expense.amount = amount;
      expense.currency = currency;
      expense.converted_amount = conversion.value;
      expense.updated_at = now;
    }
  } else {
    // Create new expense
    const expense = {
      id: generateId(),
      label: label,
      amount: amount,
      currency: currency,
      converted_amount: conversion.value,
      created_at: now,
      updated_at: now
    };
    state.expenses.push(expense);
  }
  
  // Recompute spent amount
  state.budget.spent_amount = recomputeSpentAmount(state.expenses);
  
  // Persist
  saveExpenses(state.expenses);
  saveBudget(state.budget);
  
  hideModal();
  showNotice(isEdit ? 'Gasto actualizado' : 'Gasto agregado', 'success');
  render();
}

/**
 * Show delete confirmation in modal
 */
function showDeleteConfirmation() {
  const deleteSection = document.getElementById('expense-delete-section');
  if (!deleteSection) return;
  
  // Replace delete button with confirmation UI
  deleteSection.innerHTML = `
    <p class="delete-confirm-text">¿Estás seguro de eliminar este gasto?</p>
    <div class="delete-confirm-actions">
      <button type="button" class="btn btn-danger" data-action="confirm-delete">Sí, eliminar</button>
      <button type="button" class="btn btn-secondary" data-action="cancel-delete">Cancelar</button>
    </div>
  `;
  
  // Attach handlers
  deleteSection.querySelector('[data-action="confirm-delete"]').addEventListener('click', function() {
    handleDeleteExpense(state.editingExpenseId);
  });
  
  deleteSection.querySelector('[data-action="cancel-delete"]').addEventListener('click', function() {
    // Restore original delete button
    deleteSection.innerHTML = `
      <button type="button" class="btn btn-danger btn-full" data-action="delete-expense">Eliminar Gasto</button>
    `;
    // Re-attach delete handler
    deleteSection.querySelector('[data-action="delete-expense"]').addEventListener('click', function() {
      showDeleteConfirmation();
    });
  });
}

/**
 * Handle expense delete
 * @param {string} expenseId
 */
function handleDeleteExpense(expenseId) {
  state.expenses = state.expenses.filter(e => e.id !== expenseId);
  
  // Recompute spent amount
  state.budget.spent_amount = recomputeSpentAmount(state.expenses);
  
  // Persist
  saveExpenses(state.expenses);
  saveBudget(state.budget);
  
  hideModal();
  showNotice('Gasto eliminado', 'success');
  render();
}

/**
 * Event delegation for expense actions
 * @param {Event} e
 */
function handleExpenseListClick(e) {
  // Find the expense item that was clicked
  const expenseItem = e.target.closest('[data-action="edit-expense"]');
  if (expenseItem) {
    const id = expenseItem.dataset.id;
    handleEditExpenseClick(id);
  }
}

// =============================================================================
// EVENT HANDLERS - MODAL
// =============================================================================

/**
 * Handle form submit inside modal
 * @param {HTMLFormElement} form
 */
function handleModalFormSubmit(form) {
  // Route to appropriate handler based on modal mode
  if (state.modalMode === 'create-budget' || state.modalMode === 'edit-budget') {
    handleBudgetFormSubmit(form);
  } else if (state.modalMode === 'create-expense' || state.modalMode === 'edit-expense') {
    handleExpenseFormSubmit(form);
  }
}

/**
 * Handle modal overlay click (close on backdrop click)
 * @param {Event} e
 */
function handleModalOverlayClick(e) {
  if (e.target.id === 'modal-overlay') {
    hideModal();
  }
}

/**
 * Handle escape key to close modal
 * @param {Event} e
 */
function handleKeyDown(e) {
  if (e.key === 'Escape' && state.modalMode) {
    hideModal();
  }
}

// =============================================================================
// INITIALIZATION
// =============================================================================

/**
 * Initialize the application
 */
async function init() {
  // Try to load currencies from cache first
  let currencies = loadCurrencies();
  
  if (!currencies) {
    // Try to fetch from API
    try {
      currencies = await fetchCurrencies();
      saveCurrencies(currencies);
    } catch (error) {
      console.error('Failed to fetch currencies:', error);
      // Check if we have cached currencies as fallback
      currencies = loadCurrencies();
    }
  } else {
    // We have cache, but try to refresh in background (fire and forget)
    // Per spec: if fetch fails but cache exists, use cached currencies
    fetchCurrencies()
      .then(freshCurrencies => {
        saveCurrencies(freshCurrencies);
        state.currencies = freshCurrencies;
        // Re-render to update currency selects with fresh data
        render();
      })
      .catch(() => {
        // Silently ignore - we have cache
      });
  }
  
  if (!currencies) {
    // No currencies available - show blocking error
    showBlockingError();
    state.currenciesLoaded = false;
    return;
  }
  
  state.currencies = currencies;
  state.currenciesLoaded = true;
  hideBlockingError();
  
  // Load budget and expenses
  state.budget = loadBudget();
  state.expenses = loadExpenses();
  
  // If budget exists, always recompute spent_amount from expenses
  // This handles any data corruption or inconsistency
  if (state.budget) {
    const computedSpent = recomputeSpentAmount(state.expenses);
    if (state.budget.spent_amount !== computedSpent) {
      console.log('Correcting spent_amount from', state.budget.spent_amount, 'to', computedSpent);
      state.budget.spent_amount = computedSpent;
      saveBudget(state.budget);
    }
    
    // Opportunistically refresh rates if stale (>24 hours)
    maybeRefreshRates();
  }
  
  // Set up event listeners
  setupEventListeners();
  
  // Initial render
  render();
}

/**
 * Set up all event listeners
 */
function setupEventListeners() {
  // Budget buttons
  document.getElementById('create-budget-btn')
    .addEventListener('click', handleCreateBudgetClick);
  
  document.getElementById('edit-budget-btn')
    .addEventListener('click', handleEditBudgetClick);
  
  // Expense button
  document.getElementById('add-expense-btn')
    .addEventListener('click', handleAddExpenseClick);
  
  // Event delegation for expense list actions
  document.getElementById('expenses-list')
    .addEventListener('click', handleExpenseListClick);
  
  // Modal events
  const modalOverlay = document.getElementById('modal-overlay');
  
  modalOverlay.addEventListener('click', handleModalOverlayClick);
  document.getElementById('modal-close-btn').addEventListener('click', hideModal);
  
  // Escape key to close modal
  document.addEventListener('keydown', handleKeyDown);
  
  // Breakdown toggle
  document.getElementById('breakdown-toggle')
    .addEventListener('click', handleBreakdownToggle);
}

/**
 * Handle breakdown toggle button click
 */
function handleBreakdownToggle() {
  const toggle = document.getElementById('breakdown-toggle');
  const list = document.getElementById('breakdown-list');
  
  toggle.classList.toggle('expanded');
  list.classList.toggle('hidden');
}

// Start the app when DOM is ready
document.addEventListener('DOMContentLoaded', init);
