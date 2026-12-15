// clarity-server/lib/exitCodes.js
// Load exit codes from shared/exit-codes.json (shared across the server).

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load exit codes from shared JSON file
function loadExitCodes() {
    const exitCodesPath = path.resolve(__dirname, '../../shared/exit-codes.json');
    try {
        const data = JSON.parse(fs.readFileSync(exitCodesPath, 'utf-8'));
        return { codes: data.codes, messages: data.messages };
    } catch (error) {
        // Fallback if shared file not found
        console.warn(`[CONFIG] Could not load exit-codes.json: ${error.message}`);
        console.warn('[CONFIG] Using hardcoded exit codes as fallback');
        return {
            codes: {
                SUCCESS: 0,
                ERR_PROJECTS_ROOT_NOT_SET: 10,
                ERR_PROJECTS_ROOT_NOT_FOUND: 11,
                ERR_PROJECTS_JSON_INVALID: 12,
                ERR_PROJECTS_JSON_SCHEMA: 13,
                ERR_NOT_IN_LAYOUT: 14,
                ERR_PORT_IN_USE: 20,
                ERR_SERVER_STARTUP: 21
            },
            messages: {}
        };
    }
}

const { codes, messages } = loadExitCodes();

export const ExitCode = {
    SUCCESS: codes.SUCCESS ?? 0,
    ERR_PROJECTS_ROOT_NOT_SET: codes.ERR_PROJECTS_ROOT_NOT_SET ?? 10,
    ERR_PROJECTS_ROOT_NOT_FOUND: codes.ERR_PROJECTS_ROOT_NOT_FOUND ?? 11,
    ERR_PROJECTS_JSON_INVALID: codes.ERR_PROJECTS_JSON_INVALID ?? 12,
    ERR_PROJECTS_JSON_SCHEMA: codes.ERR_PROJECTS_JSON_SCHEMA ?? 13,
    ERR_NOT_IN_LAYOUT: codes.ERR_NOT_IN_LAYOUT ?? 14,
    ERR_PORT_IN_USE: codes.ERR_PORT_IN_USE ?? 20,
    ERR_SERVER_STARTUP: codes.ERR_SERVER_STARTUP ?? 21,

    /**
     * Get error message for a given exit code
     * @param {number} code - The exit code
     * @returns {string} The error message
     */
    getMessage(code) {
        return messages[String(code)] || `Unknown error (code ${code})`;
    }
};

export default ExitCode;
