/**
 * Brett, 2026-11-19: at the rail's narrowest width, a key that cannot narrow it
 * further was silent, so it seemed ignored. Reaching or pressing past either
 * end says "Narrowest" or "Widest".
 */
import React from 'react'
import { render, fireEvent } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const Sidebar = require('../../src/components/Sidebar.jsx').default

const handle = () => document.querySelector('[role="separator"]')

beforeEach(() => { localStorage.clear(); announce.mockClear() })

it('Home says "Narrowest", and Left at the narrowest says it again', () => {
  render(<FluentProvider theme={webLightTheme}><Sidebar><div /></Sidebar></FluentProvider>)
  fireEvent.keyDown(handle(), { key: 'Home' })
  fireEvent.keyDown(handle(), { key: 'ArrowLeft' })
  expect(announce.mock.calls.map(c => c[0])).toEqual(['Narrowest', 'Narrowest'])
})

it('End says "Widest"; a step in between says nothing', () => {
  render(<FluentProvider theme={webLightTheme}><Sidebar><div /></Sidebar></FluentProvider>)
  fireEvent.keyDown(handle(), { key: 'End' })
  fireEvent.keyDown(handle(), { key: 'ArrowLeft' })
  expect(announce.mock.calls.map(c => c[0])).toEqual(['Widest'])
})
