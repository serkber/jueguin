---
name: paid-generation-confirm
description: Never spend paid credits (Scenario, PixelLab, any paid AI / cloud API) without the user's explicit confirmation of that exact run. Use before ANY call that starts a paid generation, upscale, pixelation, video, 3D or audio job, including follow-up and retry runs.
---

# Paid generation: confirm first, every time

Paid AI services (Scenario Creative Units, PixelLab credits, any other paid API) cost the user real money. A job is
started **only** after the user has confirmed that exact run in chat.

## Before every paid call

1. Stop and tell the user, in one short message:
   - the model / tool and what it will produce;
   - how many runs and outputs (`numOutputs`, retries, chained steps such as a second pass);
   - the cost: known from a previous identical job's `billing.cuCost`, or "unknown" (never guess low);
   - the risks that could waste it (e.g. "this model expects real people; a pixel sprite may not move").
2. Wait for a clear yes. "Try plan X" approves the plan's described steps and cost only; anything added later
   (an extra output, a second pass, a retry, a more expensive model) needs a new confirmation.
3. Prefer the cheapest test that answers the question: 1 output, lowest resolution / duration, no paid
   post-processing (pixelate, upscale, background removal) while testing — do those locally or only after the
   user picks a result.

## After the run

- Report the exact cost from the job's `billing` and the running total for the session.
- A failed or useless result is reported as such; don't retry on your own.

## Never

- Chain several paid jobs in one script without the user approving the whole chain and its total cost.
- Retry, re-roll seeds or "try one more" without asking.
- Treat a previous approval as covering a new run.
