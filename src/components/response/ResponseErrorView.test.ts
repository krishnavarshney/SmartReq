import { describe, expect, it } from 'vitest';
import { errorResponse, precheckRequest } from '../../api';
import { ApiResponse, FinalApiRequest } from '../../types';
import { classifyResponseError } from './ResponseErrorView';

const makeRequest = (overrides: Partial<FinalApiRequest> = {}): FinalApiRequest => ({
  method: 'GET',
  url: 'https://api.example.com/users',
  headers: [],
  body: undefined,
  settings: { sslVerification: true, followRedirects: true },
  ...overrides,
});

const makeResponse = (overrides: Partial<ApiResponse> = {}): ApiResponse => ({
  ...errorResponse('Network Error', 'Could not send request', 'Could not reach the server.', Date.now()),
  ...overrides,
});

describe('classifyResponseError', () => {
  it('classifies Unresolved Variable with an origin variable without falling into Invalid URL or CORS', () => {
    const req = makeRequest({ url: '{{baseUrl}}/users' });
    const res = precheckRequest(req, Date.now())!;

    const result = classifyResponseError(res, req, { agentEnabled: false });
    expect(result.kind).toBe('unresolved-variable');
    expect(result.title).toBe('Unresolved variable');
    expect(result.message).toContain('{{baseUrl}}');
    expect(result.hint).toContain('Define the variable');
    expect(result.agentTip).toBe(false);
    expect(result.isPrecheck).toBe(true);
    expect(result.canOpenUrl).toBe(false);
  });

  it('classifies Unresolved Variable with a path or query variable without falling into CORS', () => {
    const pathReq = makeRequest({ url: 'https://api.example.com/users/{{userId}}' });
    const pathRes = precheckRequest(pathReq, Date.now())!;
    const pathResult = classifyResponseError(pathRes, pathReq, { agentEnabled: false });

    expect(pathResult.kind).toBe('unresolved-variable');
    expect(pathResult.hint).toContain('Define the variable');
    expect(pathResult.agentTip).toBe(false);
    expect(pathResult.canOpenUrl).toBe(false);

    const queryReq = makeRequest({ url: 'https://api.example.com/users?token={{cancel_token}}' });
    const queryRes = precheckRequest(queryReq, Date.now())!;
    const queryResult = classifyResponseError(queryRes, queryReq, { agentEnabled: false });

    expect(queryResult.kind).toBe('unresolved-variable');
    expect(queryResult.hint).toContain('Define the variable');
    expect(queryResult.agentTip).toBe(false);
    expect(queryResult.canOpenUrl).toBe(false);
  });

  it('classifies Script Error and surfaces body.hint without CORS or timeout misclassification', () => {
    const req = makeRequest({
      url: 'https://api.example.com/users',
      preRequestError: 'ReferenceError: token timed out',
    });
    const res = precheckRequest(req, Date.now())!;

    const result = classifyResponseError(res, req, { agentEnabled: false });
    expect(result.kind).toBe('script-error');
    expect(result.title).toBe('Pre-request script failed');
    expect(result.message).toBe('ReferenceError: token timed out');
    expect(result.hint).toBe('Fix the script in the Scripts tab. The request was not sent.');
    expect(result.agentTip).toBe(false);
    expect(result.isPrecheck).toBe(true);
    expect(result.canOpenUrl).toBe(false);
  });

  it('classifies Invalid URL from precheckRequest and surfaces body.hint', () => {
    const req = makeRequest({ url: 'http://[::1' });
    const res = precheckRequest(req, Date.now())!;

    const result = classifyResponseError(res, req, { agentEnabled: false });
    expect(result.kind).toBe('invalid-url');
    expect(result.title).toBe('Invalid URL');
    expect(result.hint).toBe('Use a full address such as https://api.example.com/users.');
    expect(result.agentTip).toBe(false);
    expect(result.isPrecheck).toBe(true);
    expect(result.canOpenUrl).toBe(false);
  });

  it('classifies Timeout errors cleanly', () => {
    const req = makeRequest({ settings: { sslVerification: true, followRedirects: true, timeoutMs: 5000 } });
    const res = errorResponse('Timeout', 'Request timed out', 'No response within 5s.', Date.now(), 'Check that the server is responding.');

    const result = classifyResponseError(res, req, { agentEnabled: false });
    expect(result.kind).toBe('timeout');
    expect(result.title).toBe('Request timed out');
    expect(result.agentTip).toBe(false);
    expect(result.isPrecheck).toBe(false);
    expect(result.canOpenUrl).toBe(true);
  });

  it('classifies Cancelled errors cleanly', () => {
    const req = makeRequest();
    const res = errorResponse('Cancelled', 'Request cancelled', 'The request was cancelled before a response arrived.', Date.now());

    const result = classifyResponseError(res, req, { agentEnabled: false });
    expect(result.kind).toBe('cancelled');
    expect(result.title).toBe('Request cancelled');
    expect(result.agentTip).toBe(false);
    expect(result.isPrecheck).toBe(false);
  });

  it('classifies viaAgent responses with body.error and body.hint', () => {
    const req = makeRequest();
    const res = makeResponse({
      via: 'agent',
      statusText: 'Network Error',
      body: {
        error: 'Connection refused',
        message: 'connect ECONNREFUSED 127.0.0.1:8080',
        hint: 'Make sure the local API server is listening on port 8080.',
      },
    });

    const result = classifyResponseError(res, req, { agentEnabled: true });
    expect(result.kind).toBe('agent');
    expect(result.title).toBe('Connection refused');
    expect(result.hint).toBe('Make sure the local API server is listening on port 8080.');
    expect(result.agentTip).toBe(false);
    expect(result.canOpenUrl).toBe(true);
  });

  it('classifies generic network errors and toggles agentTip based on agentEnabled', () => {
    const req = makeRequest({ url: 'https://api.example.com/users' });
    const res = makeResponse();

    const withoutAgent = classifyResponseError(res, req, { agentEnabled: false });
    expect(withoutAgent.kind).toBe('network');
    expect(withoutAgent.title).toBe('Could not get a response');
    expect(withoutAgent.agentTip).toBe(true);
    expect(withoutAgent.canOpenUrl).toBe(true);

    const withAgent = classifyResponseError(res, req, { agentEnabled: true });
    expect(withAgent.kind).toBe('network');
    expect(withAgent.agentTip).toBe(false);
  });
});
