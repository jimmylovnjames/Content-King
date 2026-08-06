/** Entry worker for the vitest pool: hosts the Durable Object under test. */
export { RateGovernorDO } from '../workers/dispatch/src/governor';

export default {
  async fetch(): Promise<Response> {
    return new Response('test worker');
  },
};
