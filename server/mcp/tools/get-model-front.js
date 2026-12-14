import { preferredReviewAgent } from '../../../public/review.js';
import { data, point, modelFront } from '../../agents/model-front.js';
import { z } from 'zod';
import { knownAgentIds, agentError } from '../../agents/index.js';
import { frontOf, onFront, resolvedPick, scoreOf, beatenBy } from '../../../public/model-front.js';

const errorResult = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

export const getModelFrontTool = {
  name: 'get_model_front',
  description:
    'Which agent/model/effort settings give the most quality for their cost and time, from the same '
    + 'benchmark data as the dispatch dialog\'s model picker. Use it when choosing a model for '
    + 'spawn_session, a handoff, an advisor or a reviewer. `front` lists every setting nothing beats on '
    + 'quality, cost and time together, cheapest first. `onCurve: false` marks a setting that is on the '
    + 'front only for being faster. Pass `pick` to check one setting against the whole installed-agent '
    + 'front, regardless of filters: whether it is on the front, and the best setting that beats it. '
    + 'An unscored pick has no numbers or verdict. Numbers measure doing a coding task, not reviewing one: '
    + 'quality is Wrangler-bench, Terminal-Bench and Arena\'s agent leaderboard averaged at equal weight with Arena rescaled onto Terminal-Bench\'s scale; cost and time are Terminal-Bench\'s. Only settings this board can launch. Read-only.',
  inputSchema: {
    reviewFor: z.string().optional().describe('Source provider for an independent review. Returns reviewAgent using declared provider preference, excluding this provider; defaults to the calling session provider.'),
    agent: z.string().optional().describe(`Only this agent's front settings (${knownAgentIds().join(', ')}); does not restrict pick judgement.`),
    maxUsd: z.number().positive().optional().describe('Leave out front settings costing more than this per task.'),
    minQuality: z.number().min(0).max(100).optional().describe('Leave out front settings scoring below this Wrangler-bench quality.'),
    pick: z.object({ agent: z.string(), model: z.string(), effort: z.string().optional() }).optional()
      .describe('A setting to judge. Omit effort (or pass "") for Auto, scored as the effort the agent will use.'),
  },
  async handler({ deps, caller }, args = {}) {
    const agents = await deps.agents();
    const frontData = deps.frontData ?? data;
    const sourceAgent = args.reviewFor ?? deps.sessionManager?.entryFor?.(caller)?.agent;
    if (!agents.some((a) => a.id === sourceAgent) && agentError(sourceAgent)) return errorResult(agentError(sourceAgent));
    for (const id of [args.agent, args.pick?.agent]) {
      if (id !== undefined && !agents.some((a) => a.id === id)) {
        return errorResult(`Unknown or unavailable agent "${id}". Valid agents: ${agents.map((a) => a.id).join(', ') || '(none installed)'}.`);
      }
    }
    if (args.pick) {
      const agent = agents.find((a) => a.id === args.pick.agent);
      if (!agent.models.some((m) => m.value === args.pick.model)) {
        return errorResult(`Unknown model "${args.pick.model}" for agent "${agent.id}". Valid models: ${agent.models.map((m) => m.value).join(', ')}.`);
      }
    }

    const structuredContent = {
      reviewAgent: preferredReviewAgent(sourceAgent, agents)?.id ?? null,
      providers: agents.map((a) => ({ id: a.id, label: a.label || a.id, reviewPriority: a.reviewPriority ?? null })),
      ...modelFront(agents, args, {}, frontData),
    };
    if (args.pick) {
      const front = frontOf(agents, frontData);
      const resolved = resolvedPick(agents, args.pick);
      const measured = frontData.models[resolved.agent]?.[resolved.model];
      const score = Object.hasOwn(measured || {}, resolved.effort || '') ? scoreOf(resolved, frontData) : null;
      structuredContent.pick = { ...args.pick, resolvedEffort: resolved.effort || '', scored: !!score };
      if (score) {
        const beaten = beatenBy(front, resolved, frontData);
        Object.assign(structuredContent.pick, {
          quality: score.quality, usd: score.usd, minutes: score.minutes,
          onFront: onFront(front, resolved), beatenBy: beaten ? point(beaten) : null,
        });
      }
    }
    return { content: [{ type: 'text', text: JSON.stringify(structuredContent, null, 2) }], structuredContent };
  },
};
