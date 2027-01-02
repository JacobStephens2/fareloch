# Estimating food from one photo

Research checked January 1, 2027. No photos were sent to OpenAI. The costs below are calculations at published rates. Fareloch’s own accuracy, latency and average bill remain unmeasured.

**Use GPT-5.4 mini for an editable first estimate.** The example below costs about $2.95 per 1,000 analyses. Published results show enough error to make [review before logging](adr/0004-food-photo-analysis.md) essential, especially for portions.

## How much can the estimate miss?

The [NutriVisRAG preprint, sections 2.2–2.4 and Table S1](https://arxiv.org/html/2611.08054v1) tested GPT-5.4 mini on meal photos. Its closest comparison to Fareloch asked for structured estimates per visible food, summed them by meal and provided no reference examples. Images were at most 800 pixels on the long side.

| Evaluation set | Photos | Calories | Protein | Carbs | Fat |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nutrition5k, overhead cafeteria photos with weighed ingredients | 815 | 47.2% | 45.8% | 66.2% | 62.2% |
| SNAPMe, phone photos paired with self-reported dietary records | 323 | 35.0% | 40.1% | 39.4% | 46.5% |

Each percentage is the mean absolute error divided by the mean reference value for that nutrient across the dataset. Individual meals can differ widely. The study used its own prompts and image selection, including a custom Nutrition5k split. Its results give no error bound for a particular Fareloch estimate. [Study methods and results](https://arxiv.org/html/2611.08054v1)

## Cost of one analysis

These [standard API rates](https://developers.openai.com/api/docs/pricing) are in USD per million tokens for short requests. The example uses one 1024 × 1024 photo, 600 additional input tokens for the prompt, schema and note, 350 output tokens, no cache hits, no tools and no regional processing surcharge.

| Model | Input | Cached input | Output | Example per 1,000 analyses |
| --- | ---: | ---: | ---: | ---: |
| [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) | $0.75 | $0.075 | $4.50 | $2.95 |
| [GPT-5.4](https://developers.openai.com/api/docs/models/gpt-5.4) | $2.50 | $0.25 | $15.00 | $9.82 |

Both models accept images and return structured text. Full GPT-5.4 costs 3.33 times as much at equal usage. Its higher score on [OpenAI’s general multimodal benchmark](https://openai.com/index/introducing-gpt-5-4-mini-and-nano/) leaves the improvement on meals unknown. Compare both on the same weighed portions before paying the difference.

- **Image.** At high detail both models allow up to 2,500 patches and a 2,048-pixel longest side. The example needs 32 × 32 patches of 32 × 32 pixels. The billable estimate is `ceil(1,024 × 1.2) = 1,229` input tokens, about $0.000922 on mini. OpenAI notes that rounding can shift the count by one token. [Vision token calculation](https://developers.openai.com/api/docs/guides/images-vision#patch-based-image-tokenization)
- **Whole request.** At mini rates, `((1,229 + 600) × 0.75 + 350 × 4.50) / 1,000,000 = $0.00294675`. This works out to roughly 3,400 such requests for the [default $10 monthly budget](photo-logging.md#controlling-spending), before allowing for outstanding reservations or changes in usage.
- **Budget reservation.** The [Fareloch provider](../server/src/photo-provider.ts) allows 8,192 uncached input tokens **including** the image and caps output at 2,048 tokens. At mini rates this reserves `(8,192 × 0.75 + 2,048 × 4.50) / 1,000,000 = $0.01536` per call. This ceiling assumes the request stays within the input allowance. Only the output cap is enforced by [the Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create). Recheck the allowance and rates when changing model, resolution, instructions, schema or note length.

For each attempt use [response usage](https://developers.openai.com/api/reference/resources/responses/methods/create) and the [cached token count](https://developers.openai.com/api/docs/guides/prompt-caching). Let `I = usage.input_tokens`, `C = usage.input_tokens_details.cached_tokens` and `O = usage.output_tokens`. Estimate mini cost in millionths of a dollar as `ceil((I − C) × 0.75 + C × 0.075 + O × 4.50)`. Input already includes the photo. Output includes any reasoning tokens. Record usage even for an unusable or discarded draft. If a timeout leaves charges unknown, keep the reservation until reconciled.

## Request and privacy

- [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) supports the Responses API, image input and Structured Outputs. Its snapshot is `gpt-5.4-mini-2026-03-17`. Rate limits depend on the account tier. The free tier does not support this model.
- For [one foreground request](https://developers.openai.com/api/reference/resources/responses/methods/create) to `POST /v1/responses`, use `store: false` and `reasoning.effort` set to `none`. Send one `input_image` with a [base64 JPEG data URL](https://developers.openai.com/api/docs/guides/images-vision) in `image_url`, `detail` set to `high` and the note in `input_text`. The [provider](../server/src/photo-provider.ts) re-encodes the JPEG and limits each side to 1,024 pixels. The [photo contract](../server/src/photo-contract.ts) allows a 500-character note and up to 20 items.
- Use [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) with `text.format` set to a named `json_schema`, `strict: true`, a root object containing `items`, every property required and `additionalProperties: false` on each object. Ask for nutrient totals for the stated quantity and allow an empty array for unrecognizable food. Check completion, refusals, numeric ranges and units before offering a draft. A valid schema cannot establish portion accuracy.
- [OpenAI’s data controls](https://developers.openai.com/api/docs/guides/your-data) exclude API data from model training by default unless the customer opts in. Setting `store: false` skips ordinary response storage. Abuse-monitoring logs may retain content for up to 30 days by default, with legal and safety exceptions, including [flagged images](https://developers.openai.com/api/docs/guides/your-data#image-and-file-inputs). Disclose the photo and note transfer before sending. Distinguish [Fareloch discarding the photo](photo-logging.md#reviewing-the-estimate) from OpenAI’s retention policy. Keep photos, notes and food names out of usage logs and cost emails.

## Ideas to test

1. [MacroFactor](https://help.macrofactorapp.com/en/articles/258-ai-food-logging) suggests framing the whole plate and adding a description. Give a short example that conveys information the camera misses, such as “I ate half and used a tablespoon of olive oil.”
2. [MyFitnessPal](https://support.myfitnesspal.com/hc/en-us/articles/360045761612-How-to-use-the-Meal-Scanner) lets people adjust servings and add missing foods during review. Let someone add an omitted side or correct a portion without paying for a second analysis.
3. [Google’s Nutrition5k repository](https://github.com/google-research-datasets/Nutrition5k) provides ingredient weights, nutrient totals, a test split and evaluation scripts. Compare models on the same held-out images plus weighed examples of everyday mixed dishes. Record mean absolute error in kcal and grams, missed foods, time to correct the estimate and cost per reviewed meal.
