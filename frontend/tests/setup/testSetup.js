/**
 * Test Setup - Global test configuration and utilities
 * Configures DOM environment and accessibility testing helpers
 */

import '@testing-library/jest-dom';
import { cleanup, getConfig } from '@testing-library/react';
import { configure as configureUserEventDom } from '@testing-library/dom';
import { jest } from '@jest/globals';
import { TextDecoder, TextEncoder } from 'util';

// Set up TextDecoder and TextEncoder for Node environment
global.TextDecoder = TextDecoder;
global.TextEncoder = TextEncoder;

// Global test utilities
global.console = {
  ...console,
  // Capture console.log calls for testing
  log: jest.fn(console.log),
  info: jest.fn(console.info),
  warn: jest.fn(console.warn),
  error: jest.fn(console.error),
};

// Mock window.matchMedia for theme detection
global.matchMedia = global.matchMedia || function (query) {
  return {
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  };
};

// Mock speechSynthesis for TTS testing
global.speechSynthesis = {
  speak: jest.fn(),
  cancel: jest.fn(),
  pause: jest.fn(),
  resume: jest.fn(),
  getVoices: jest.fn(() => []),
  pending: false,
  speaking: false,
  paused: false
};

// Mock webkitSpeechRecognition for voice input testing
global.webkitSpeechRecognition = jest.fn(() => ({
  continuous: false,
  interimResults: false,
  lang: 'en-US',
  start: jest.fn(),
  stop: jest.fn(),
  abort: jest.fn(),
  onstart: null,
  onresult: null,
  onerror: null,
  onend: null
}));

// Mock fetch for API calls
global.fetch = jest.fn();

// Mock ResizeObserver for UI components
global.ResizeObserver = jest.fn(() => ({
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
}));

// Mock IntersectionObserver for UI components
global.IntersectionObserver = jest.fn(() => ({
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
}));

// user-event drives @testing-library/dom 10; @testing-library/react 13 wraps
// events in React's act() only in its own copy (dom 8). Unwrapped, every
// keystroke's update ran outside act() and printed a warning with a stack trace
// (570 in pairingPages alone). Give user-event's copy the same wrappers.
const { asyncWrapper, eventWrapper } = getConfig();
configureUserEventDom({ asyncWrapper, eventWrapper });

// Popups (Fluent Menu, Popover, Tooltip) place themselves with floating-ui.
// jsdom has no layout, so every answer is 0,0 - but getting it calls
// getComputedStyle many times per open, and jsdom answers each by walking every
// CSS rule Griffel has injected: about a third of a menu test's time, enough to
// push menu tests past their time limit when the machine is busy. Answer 0,0
// directly. Nothing tested reads a popup's position.
jest.mock('@floating-ui/dom', () => ({
  ...jest.requireActual('@floating-ui/dom'),
  computePosition: async (_reference, _floating, { placement = 'bottom', strategy = 'absolute' } = {}) =>
    ({ x: 0, y: 0, placement, strategy, middlewareData: {} })
}));

// Clean up after each test
afterEach(() => {
  cleanup();
  jest.clearAllMocks();

  // Clear any timers
  jest.clearAllTimers();

  // Reset console mocks
  console.log.mockClear();
  console.info.mockClear();
  console.warn.mockClear();
  console.error.mockClear();
});

// Test utilities for accessibility
export const mockScreenReader = {
  announcements: [],
  announce: jest.fn((text) => {
    mockScreenReader.announcements.push({
      text,
      timestamp: Date.now()
    });
  }),
  clear: () => {
    mockScreenReader.announcements = [];
    mockScreenReader.announce.mockClear();
  }
};

// Test utilities for message flow
export const mockMessageFlow = {
  messages: [],
  callbacks: {},
  addMessage: jest.fn((message) => {
    mockMessageFlow.messages.push(message);
  }),
  clearMessages: () => {
    mockMessageFlow.messages = [];
    mockMessageFlow.addMessage.mockClear();
  },
  setCallbacks: (callbacks) => {
    mockMessageFlow.callbacks = { ...mockMessageFlow.callbacks, ...callbacks };
  }
};

// Accessibility test helpers
export const waitForAnnouncement = async (expectedText) => {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Expected announcement "${expectedText}" not found within timeout`));
    }, 1000);

    const checkAnnouncement = () => {
      const found = mockScreenReader.announcements.find(a => a.text.includes(expectedText));
      if (found) {
        clearTimeout(timeout);
        resolve(found);
      } else {
        setTimeout(checkAnnouncement, 10);
      }
    };

    checkAnnouncement();
  });
};

// Message flow test helpers
export const waitForMessage = async (messageType, timeout = 1000) => {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`Message type "${messageType}" not found within ${timeout}ms`));
    }, timeout);

    const checkMessage = () => {
      const found = mockMessageFlow.messages.find(m => m.type === messageType);
      if (found) {
        clearTimeout(timeoutId);
        resolve(found);
      } else {
        setTimeout(checkMessage, 10);
      }
    };

    checkMessage();
  });
};

// Jest DOM matchers
expect.extend({
  toHaveAccessibleName(element, expectedName) {
    const accessibleName = element.getAttribute('aria-label') ||
                          element.getAttribute('aria-labelledby') ||
                          element.textContent;

    const pass = accessibleName === expectedName;

    return {
      message: () => pass
        ? `Expected element not to have accessible name "${expectedName}"`
        : `Expected element to have accessible name "${expectedName}", got "${accessibleName}"`,
      pass
    };
  },

  toHaveBeenAnnounced(text) {
    const announced = mockScreenReader.announcements.some(a => a.text.includes(text));

    return {
      message: () => announced
        ? `Expected "${text}" not to have been announced`
        : `Expected "${text}" to have been announced`,
      pass: announced
    };
  }
});