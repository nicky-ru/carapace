import {
  buildAgentRegistration,
  buildLlmsTxt,
  buildOpenApiDocument,
  buildSecurityTxt,
  buildSkillMd,
} from '@carapace/schemas';
import { Router } from 'express';

export function createDiscoveryRouter(baseUrl: string): Router {
  const router = Router();

  router.get('/llms.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send(buildLlmsTxt(baseUrl));
  });

  router.get('/openapi.json', (_req, res) => {
    res.status(200).json(buildOpenApiDocument(baseUrl));
  });

  router.get('/SKILL.md', (_req, res) => {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.status(200).send(buildSkillMd(baseUrl));
  });

  router.get('/.well-known/agent-registration.json', (_req, res) => {
    res.status(200).json(buildAgentRegistration(baseUrl));
  });

  router.get('/.well-known/security.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send(buildSecurityTxt(baseUrl));
  });

  return router;
}
