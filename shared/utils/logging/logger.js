/**
 * Unified Logging System
 *
 * Single Logger class that works in both browser and Node.js environments.
 * Environment-specific behavior (storage) is handled internally.
 *
 * Usage:
 *   import { logger, LOG_CATEGORIES, LOG_LEVELS } from '@shared/utils/logging/logger.js';
 *   logger.info(LOG_CATEGORIES.MESSAGE_PIPELINE, 'message_pipeline.send', 'Sending message');
 */

import { LOG_LEVELS, LOG_LEVEL_NAMES, LOG_CATEGORIES, LOG_SUBBLOCKS } from './constants.js';

const STORAGE_KEY = 'logging_config';
const CONFIG_VERSION = '2.1';  // Force reset - ERROR level for MESSAGE_PIPELINE (quieter logs)

/**
 * Detect runtime environment
 */
const IS_BROWSER = typeof window !== 'undefined' && typeof window.document !== 'undefined';

/**
 * Logger Class - Unified implementation for browser and Node.js
 *
 * Provides structured logging with category/subblock filtering and log levels.
 * Configuration is persisted to localStorage (browser) or read from env vars (Node.js).
 */
class Logger {
  constructor() {
    // Default configuration - quieter defaults for production use
    this.config = {
      version: CONFIG_VERSION,
      globalLevel: LOG_LEVELS.ERROR,     // Show only ERROR by default
      enabledCategories: new Set(Object.values(LOG_CATEGORIES)),  // All categories enabled
      disabledSubblocks: new Set([]),   // No subblocks disabled
      categoryLevels: new Map([
        // Override global level for specific categories
        // All categories default to WARN (errors and warnings only)
        // Use logPresets.* or logger.setCategory() for verbose logging
        [LOG_CATEGORIES.TTS_VOICE, LOG_LEVELS.WARN],
        [LOG_CATEGORIES.A11Y_ANNOUNCE, LOG_LEVELS.WARN],
        [LOG_CATEGORIES.VOICE_SYNTHESIS, LOG_LEVELS.WARN],
        [LOG_CATEGORIES.MESSAGE_PIPELINE, LOG_LEVELS.ERROR],  // ERROR only - minimal verbosity
        [LOG_CATEGORIES.RENDERING, LOG_LEVELS.WARN],         // WARN level - reduced verbosity
        [LOG_CATEGORIES.SESSION_LIFECYCLE, LOG_LEVELS.WARN],
        [LOG_CATEGORIES.CONNECTION, LOG_LEVELS.WARN]         // WARN level - suppress socket_pool info logs
      ])
    };

    // Load config from environment-appropriate source
    this.loadConfig();

    // Console method mapping
    this.consoleMethods = {
      [LOG_LEVELS.ERROR]: console.error.bind(console),
      [LOG_LEVELS.WARN]: console.warn.bind(console),
      [LOG_LEVELS.INFO]: console.info.bind(console),
      [LOG_LEVELS.LOG]: console.log.bind(console),
      [LOG_LEVELS.DEBUG]: console.debug.bind(console)
    };

    // Expose to window for browser console access
    if (IS_BROWSER) {
      window.logger = this;
      window.LOG_CATEGORIES = LOG_CATEGORIES;
      window.LOG_LEVELS = LOG_LEVELS;
    }
  }

  /**
   * Core logging method with early return optimization
   * @private
   */
  _log(level, category, subblock, message, ...args) {
    // EARLY RETURN: Zero overhead when category disabled
    if (!this.config.enabledCategories.has(category)) {
      return;
    }

    // EARLY RETURN: Zero overhead when subblock disabled
    if (subblock && this.config.disabledSubblocks.has(subblock)) {
      return;
    }

    // EARLY RETURN: Filter by log level (check category-specific level first, then global)
    const effectiveLevel = this.config.categoryLevels?.get(category) ?? this.config.globalLevel;
    if (level > effectiveLevel) {
      return;
    }

    // Format prefix for console output
    const categoryDisplay = subblock
      ? `${category}/${subblock.split('.')[1] || subblock}`
      : category;
    const prefix = `[${categoryDisplay}]`;

    // Log to appropriate console method
    const consoleMethod = this.consoleMethods[level];
    if (consoleMethod) {
      consoleMethod(prefix, message, ...args);
    }
  }

  // ============================================================================
  // PUBLIC LOGGING METHODS
  // ============================================================================

  /**
   * Log an error (always visible, critical failures)
   * @param {string} category - LOG_CATEGORIES value
   * @param {string} subblock - Subblock identifier (e.g., 'connection.socket_events')
   * @param {string} message - Log message
   * @param {...any} args - Additional arguments
   */
  error(category, subblock, message, ...args) {
    this._log(LOG_LEVELS.ERROR, category, subblock, message, ...args);
    // Where else an error goes, if anywhere: the browser sets this on a dev or
    // test server's page so its errors reach that server's log
    // (frontend/src/utils/speechTrace.js). Never lets a sink's own fault through.
    if (this.errorSink) { try { this.errorSink({ category, subblock, message, args }); } catch { /* the log goes on */ } }
  }

  /**
   * Log a warning (visible by default, non-fatal issues)
   */
  warn(category, subblock, message, ...args) {
    this._log(LOG_LEVELS.WARN, category, subblock, message, ...args);
  }

  /**
   * Log info (high-level operations, major state changes)
   */
  info(category, subblock, message, ...args) {
    this._log(LOG_LEVELS.INFO, category, subblock, message, ...args);
  }

  /**
   * Log normal debug output (detailed tracking)
   */
  log(category, subblock, message, ...args) {
    this._log(LOG_LEVELS.LOG, category, subblock, message, ...args);
  }

  /**
   * Log verbose debug output (very detailed internal state)
   */
  debug(category, subblock, message, ...args) {
    this._log(LOG_LEVELS.DEBUG, category, subblock, message, ...args);
  }

  // ============================================================================
  // CONFIGURATION METHODS
  // ============================================================================

  /**
   * Enable or disable a category
   * @param {string} category - Category to enable/disable
   * @param {boolean} enabled - True to enable, false to disable
   */
  setCategory(category, enabled) {
    if (enabled) {
      this.config.enabledCategories.add(category);
    } else {
      this.config.enabledCategories.delete(category);
    }
    this.saveConfig();
    console.info(`[Logger] Category '${category}' ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * Set global log level (0=ERROR, 1=WARN, 2=INFO, 3=LOG, 4=DEBUG)
   * @param {number} level - LOG_LEVELS value
   */
  setLevel(level) {
    if (level < LOG_LEVELS.ERROR || level > LOG_LEVELS.DEBUG) {
      console.error(`[Logger] Invalid log level: ${level}. Must be 0-4.`);
      return;
    }
    this.config.globalLevel = level;
    this.saveConfig();
    console.info(`[Logger] Global log level set to ${LOG_LEVEL_NAMES[level]} (${level})`);
  }

  /**
   * Set log level for a specific category (overrides global level)
   * @param {string} category - Category to set level for
   * @param {number} level - LOG_LEVELS value, or null to remove override
   */
  setCategoryLevel(category, level) {
    if (level === null) {
      this.config.categoryLevels.delete(category);
      console.info(`[Logger] Removed level override for category '${category}'`);
    } else {
      if (level < LOG_LEVELS.ERROR || level > LOG_LEVELS.DEBUG) {
        console.error(`[Logger] Invalid log level: ${level}. Must be 0-4.`);
        return;
      }
      this.config.categoryLevels.set(category, level);
      console.info(`[Logger] Category '${category}' level set to ${LOG_LEVEL_NAMES[level]} (${level})`);
    }
    this.saveConfig();
  }

  /**
   * Enable or disable a subblock
   * @param {string} subblock - Subblock identifier (e.g., 'connection.socket_events')
   * @param {boolean} enabled - True to enable, false to disable
   */
  setSubblock(subblock, enabled) {
    if (enabled) {
      this.config.disabledSubblocks.delete(subblock);
    } else {
      this.config.disabledSubblocks.add(subblock);
    }
    this.saveConfig();
    console.info(`[Logger] Subblock '${subblock}' ${enabled ? 'enabled' : 'disabled'}`);
  }

  /**
   * Check if a category/subblock is currently enabled
   * @param {string} category - Category to check
   * @param {string} [subblock] - Optional subblock to check
   * @returns {boolean} True if enabled
   */
  isEnabled(category, subblock = null) {
    if (!this.config.enabledCategories.has(category)) {
      return false;
    }
    if (subblock && this.config.disabledSubblocks.has(subblock)) {
      return false;
    }
    return true;
  }

  /**
   * Enable all categories
   */
  enableAll() {
    this.config.enabledCategories = new Set(Object.values(LOG_CATEGORIES));
    this.config.disabledSubblocks.clear();
    this.saveConfig();
    console.info('[Logger] All categories enabled');
  }

  /**
   * Disable all categories except ERRORS
   */
  disableAll() {
    this.config.enabledCategories = new Set([LOG_CATEGORIES.ERRORS]);
    this.saveConfig();
    console.info('[Logger] All categories disabled (except ERRORS)');
  }

  /**
   * Enable only specific categories (disables all others)
   * @param {string[]} categories - Array of categories to enable
   */
  enableOnlyCategories(categories) {
    this.config.enabledCategories = new Set(categories);
    // Always ensure ERRORS is enabled
    this.config.enabledCategories.add(LOG_CATEGORIES.ERRORS);
    this.saveConfig();
    console.info('[Logger] Enabled only:', categories);
  }

  /**
   * Get current configuration (for debugging)
   */
  getConfig() {
    const categoryLevelOverrides = {};
    this.config.categoryLevels?.forEach((level, category) => {
      categoryLevelOverrides[category] = LOG_LEVEL_NAMES[level];
    });

    return {
      version: this.config.version,
      environment: IS_BROWSER ? 'browser' : 'node',
      globalLevel: LOG_LEVEL_NAMES[this.config.globalLevel],
      enabledCategories: Array.from(this.config.enabledCategories),
      disabledSubblocks: Array.from(this.config.disabledSubblocks),
      categoryLevelOverrides
    };
  }

  /**
   * Print current configuration to console
   */
  printConfig() {
    const config = this.getConfig();
    console.info('=== Logger Configuration ===');
    console.info('Environment:', config.environment);
    console.info('Global Level:', config.globalLevel);
    console.info('Enabled Categories:', config.enabledCategories);
    console.info('Disabled Subblocks:', config.disabledSubblocks);
    console.info('Category Level Overrides:', config.categoryLevelOverrides);
  }

  // ============================================================================
  // PERSISTENCE (Environment-aware)
  // ============================================================================

  /**
   * Load configuration from environment-appropriate source
   * Browser: localStorage
   * Node.js: Environment variables
   * @private
   */
  loadConfig() {
    if (IS_BROWSER) {
      this._loadFromLocalStorage();
    } else {
      this._loadFromEnvVars();
    }
  }

  /**
   * Load from localStorage (Browser)
   * @private
   */
  _loadFromLocalStorage() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) {
        return; // Use defaults
      }

      const parsed = JSON.parse(stored);
      if (parsed.version !== CONFIG_VERSION) {
        // Silent upgrade - config version changed, use new defaults
        return;
      }

      // Restore Sets and Maps from arrays
      this.config.enabledCategories = new Set(parsed.enabledCategories || []);
      this.config.disabledSubblocks = new Set(parsed.disabledSubblocks || []);
      this.config.globalLevel = parsed.globalLevel ?? LOG_LEVELS.ERROR;
      this.config.categoryLevels = new Map(parsed.categoryLevels || []);
    } catch (error) {
      console.error('[Logger] Failed to load config from localStorage:', error);
    }
  }

  /**
   * Load from environment variables (Node.js)
   * @private
   */
  _loadFromEnvVars() {
    try {
      // LOG_LEVEL environment variable (0-4 or ERROR/WARN/INFO/LOG/DEBUG)
      const envLevel = process.env.LOG_LEVEL;
      if (envLevel !== undefined) {
        const parsed = parseInt(envLevel);
        if (!isNaN(parsed) && parsed >= LOG_LEVELS.ERROR && parsed <= LOG_LEVELS.DEBUG) {
          this.config.globalLevel = parsed;
        } else {
          // Try to match by name
          const levelName = envLevel.toUpperCase();
          const levelValue = Object.entries(LOG_LEVEL_NAMES).find(([_, name]) => name === levelName)?.[0];
          if (levelValue !== undefined) {
            this.config.globalLevel = parseInt(levelValue);
          }
        }
      }

      // LOG_CATEGORIES environment variable (comma-separated list)
      const envCategories = process.env.LOG_CATEGORIES;
      if (envCategories !== undefined) {
        const categories = envCategories.split(',').map(c => c.trim()).filter(c => c.length > 0);
        if (categories.length > 0) {
          this.config.enabledCategories = new Set(categories);
          // Always ensure ERRORS is enabled
          this.config.enabledCategories.add(LOG_CATEGORIES.ERRORS);
        }
      }

      // LOG_CATEGORY_LEVELS environment variable (JSON object)
      const envCategoryLevels = process.env.LOG_CATEGORY_LEVELS;
      if (envCategoryLevels !== undefined) {
        const parsed = JSON.parse(envCategoryLevels);
        Object.entries(parsed).forEach(([category, level]) => {
          if (typeof level === 'number' && level >= LOG_LEVELS.ERROR && level <= LOG_LEVELS.DEBUG) {
            this.config.categoryLevels.set(category, level);
          }
        });
      }
    } catch (error) {
      console.error('[Logger] Failed to load config from environment variables:', error);
    }
  }

  /**
   * Save configuration to environment-appropriate storage
   * Browser: localStorage
   * Node.js: No-op (env vars are read-only)
   * @private
   */
  saveConfig() {
    if (IS_BROWSER) {
      this._saveToLocalStorage();
    }
    // Node.js: Configuration is read-only from env vars
  }

  /**
   * Save to localStorage (Browser)
   * @private
   */
  _saveToLocalStorage() {
    try {
      const toStore = {
        version: this.config.version,
        globalLevel: this.config.globalLevel,
        enabledCategories: Array.from(this.config.enabledCategories),
        disabledSubblocks: Array.from(this.config.disabledSubblocks),
        categoryLevels: Array.from(this.config.categoryLevels?.entries() || [])
      };

      localStorage.setItem(STORAGE_KEY, JSON.stringify(toStore));
    } catch (error) {
      console.error('[Logger] Failed to save config to localStorage:', error);
    }
  }

  /**
   * Reset to default configuration
   */
  resetConfig() {
    if (IS_BROWSER) {
      localStorage.removeItem(STORAGE_KEY);
    }
    this.config.enabledCategories = new Set(Object.values(LOG_CATEGORIES));  // All categories
    this.config.disabledSubblocks = new Set([]);  // No disabled subblocks
    this.config.globalLevel = LOG_LEVELS.ERROR;    // ERROR only by default
    this.config.categoryLevels = new Map([
      // Match constructor defaults
      [LOG_CATEGORIES.TTS_VOICE, LOG_LEVELS.WARN],
      [LOG_CATEGORIES.A11Y_ANNOUNCE, LOG_LEVELS.WARN],
      [LOG_CATEGORIES.VOICE_SYNTHESIS, LOG_LEVELS.WARN],
      [LOG_CATEGORIES.MESSAGE_PIPELINE, LOG_LEVELS.ERROR],  // ERROR only - minimal verbosity
      [LOG_CATEGORIES.RENDERING, LOG_LEVELS.WARN],         // WARN level - reduced verbosity
      [LOG_CATEGORIES.SESSION_LIFECYCLE, LOG_LEVELS.WARN]
    ]);
    this.saveConfig();
    console.info('[Logger] Configuration reset to defaults (ERROR global, WARN for all categories)');
  }
}

// ============================================================================
// SINGLETON EXPORT
// ============================================================================

// Create singleton logger instance
export const logger = new Logger();

// Re-export constants for convenience
export { LOG_LEVELS, LOG_LEVEL_NAMES, LOG_CATEGORIES, LOG_SUBBLOCKS };

// Default export
export default logger;
