import { PricingRunInProgressError, runDynamicPricing, type RunOptions } from "./run";

/**
 * Test helper: test files run in parallel, and only one pricing run may go at
 * a time, so wait and retry the way the worker does. Not used by the app.
 */
export async function runPricingWhenFree(options: RunOptions) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await runDynamicPricing(options);
    } catch (error) {
      if (!(error instanceof PricingRunInProgressError) || attempt >= 40) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
