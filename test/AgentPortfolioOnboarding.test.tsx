import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { PortfolioSwitcher } from '../components/PortfolioSwitcher';
import type { Portfolio } from '../types';

const defaultPortfolio: Portfolio = {
  id: 'default',
  name: 'Default Portfolio',
  description: 'Main Trading Journal',
  purpose: 'Journal',
  source: 'manual',
  isDefault: true,
  createdAt: '2020-01-01T00:00:00.000Z',
};

describe('Agent portfolio onboarding', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('opens the new agent onboarding when creating an Agent portfolio', () => {
    const onAdd = vi.fn(async () => ({ ...defaultPortfolio, id: 'agent-1', source: 'agent' as const }));
    render(
      <PortfolioSwitcher
        portfolios={[defaultPortfolio]}
        activeId={defaultPortfolio.id}
        defaultId={defaultPortfolio.id}
        canAdd
        onSelect={vi.fn()}
        onAdd={onAdd}
        onRemove={vi.fn(async () => {})}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /new portfolio/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Agent/i }));
    fireEvent.click(screen.getByRole('button', { name: /create portfolio/i }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText(/let your ai/i)).toBeInTheDocument();
    expect(screen.getByText('Gemini')).toBeInTheDocument();
    expect(screen.getByText('Hermes Agent')).toBeInTheDocument();
    expect(screen.getByText('OpenClaw')).toBeInTheDocument();
    expect(screen.getByText('Hark')).toBeInTheDocument();
    expect(document.querySelector('img[src="/agents/claude.svg"]')).toBeTruthy();
    expect(document.querySelector('img[src="/agents/gemini.svg"]')).toBeTruthy();
    expect(document.querySelector('img[src="/agents/openai.svg"]')).toBeTruthy();
    expect(document.querySelector('img[src="/agents/openclaw.svg"]')).toBeTruthy();
    expect(document.querySelector('img[src="/agents/hermes-woman.png"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(screen.getByText('Create your API key')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Agent · Claude')).toBeInTheDocument();
  });

  it('switches between Prompt, MCP, and REST on step 3, swaps cTrader to step 4, and shows Gemini copy controls', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { supabase } = await import('../lib/supabase');
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: {
        raw_key: 'jfx_pat_abcd1234_12345678901234567890123456789012',
        prefix: 'jfx_pat_abcd1234',
      },
      error: null,
    } as any);

    const onAdd = vi.fn(async () => ({ ...defaultPortfolio, id: '11111111-1111-4111-8111-111111111111', name: 'Agent Test', source: 'agent' as const }));
    const { AgentPortfolioOnboarding } = await import('../components/AgentPortfolioOnboarding');

    render(
      <AgentPortfolioOnboarding
        portfolioName="Agent Test"
        onCancel={vi.fn()}
        onComplete={vi.fn()}
        onCreatePortfolio={onAdd}
      />,
    );

    // Step 1: Select Gemini -> Step 2
    fireEvent.click(screen.getByRole('button', { name: /gemini/i }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(screen.getByText('Link cTrader first (Step 4)')).toBeInTheDocument();

    // Step 2 -> Step 3 (Connect Gemini)
    fireEvent.click(screen.getByRole('button', { name: /create api key/i }));
    expect(await screen.findByText('Connect Gemini')).toBeInTheDocument();
    expect(rpcSpy).toHaveBeenCalled();

    // Gemini-specific copy buttons & visual 3-step timeline
    expect(screen.getByRole('button', { name: /copy mcp server url/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy api key/i })).toBeInTheDocument();
    expect(screen.getByText(/open gemini desktop, go to settings and tap developer mode/i)).toBeInTheDocument();
    expect(screen.getByText(/in choose an app, tap create new/i)).toBeInTheDocument();
    expect(screen.getByText(/paste your mcp server url and tap next/i)).toBeInTheDocument();
    expect(document.querySelector('img[src="/agents/gemini-step-1.png"]')).toBeTruthy();
    expect(document.querySelector('img[src="/agents/gemini-step-2.png"]')).toBeTruthy();
    expect(document.querySelector('img[src="/agents/gemini-step-3.png"]')).toBeTruthy();

    // Expand Advanced accordion to verify MCP JSON, Prompt, REST tabs
    fireEvent.click(screen.getByRole('button', { name: /advanced: mcp json, prompt, rest/i }));

    // MCP tab (default) — valid JSON snippet with /mcp URL and Bearer header
    const mcpPre = document.querySelector('pre')?.textContent || '';
    const parsedMcp = JSON.parse(mcpPre);
    expect(parsedMcp.mcpServers['jfx-journal'].url).toMatch(/\/functions\/v1\/jfx-api\/mcp$/);
    expect(parsedMcp.mcpServers['jfx-journal'].headers.Authorization).toMatch(/^Bearer jfx_pat_••••9012$/);

    // Prompt tab
    fireEvent.click(screen.getByRole('button', { name: /^prompt$/i }));
    const promptPre = document.querySelector('pre')?.textContent || '';
    expect(promptPre).toContain('Portfolio ID: 11111111-1111-4111-8111-111111111111');
    expect(promptPre).toContain('/mcp');
    expect(promptPre).toContain('POST /v1/trades');
    expect(promptPre).toContain('"lots": 0.10');

    // REST tab
    fireEvent.click(screen.getByRole('button', { name: /^rest$/i }));
    const restPre = document.querySelector('pre')?.textContent || '';
    expect(restPre).toContain('curl -X POST');
    expect(restPre).toContain('/v1/trades');
    expect(restPre).toContain('"lots": 0.10');
    expect(restPre).toContain('X-API-Key: jfx_pat_••••9012');

    // Switch back to MCP and test connection -> POST /mcp initialize -> Step 4 (Connect cTrader)
    fireEvent.click(screen.getByRole('button', { name: /^mcp$/i }));
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
    expect(await screen.findByRole('heading', { name: 'Connect cTrader' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/functions\/v1\/jfx-api\/mcp$/),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer jfx_pat_abcd1234_12345678901234567890123456789012',
        }),
      }),
    );

    // Step 4 -> Step 5 (Skip cTrader)
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));
    expect(await screen.findByText('Agent Test is ready')).toBeInTheDocument();

    rpcSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});
