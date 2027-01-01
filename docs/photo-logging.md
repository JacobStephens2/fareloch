# Logging food from a photo

## Taking a photo

Signed-in users with verified email can start from the camera beside **+ Add Food** on a Dashboard meal or beside the barcode scanner on **Log Food**. Both paths keep the selected day and meal. Photo analysis needs an internet connection. [Delegated API tokens cannot request paid analysis](adr/0005-paid-photo-analysis-access.md).

Take a picture or choose an existing one. Add optional context such as “I ate half” or “cooked in olive oil.” Fareloch resizes the image and strips location metadata on the device. The disclosure identifies OpenAI and explains administrator notices before the user taps **Analyze photo**. The server re-encodes the image and requests no response storage. [OpenAI's own retention rules](https://developers.openai.com/api/docs/guides/your-data) still apply.

## Reviewing the estimate

Show the photo alongside the estimated foods, portions, calories, protein, carbs and fat. Let the user correct the estimate before confirming. One confirmation adds all reviewed foods to the selected meal as individually editable entries and leaves My Foods unchanged. Chicken, rice and broccoli produce three entries. Lasagna counts as one mixed dish. Cancellation leaves the meal untouched. Fareloch discards the photo in either case.

Changing an amount rescales calories and all three macronutrients. Rename foods, edit nutrients, remove items or add a missing food without another provider call. To get a fresh estimate, edit the note and choose **Reanalyze**. Each analysis uses one daily slot. An empty result allows manual entry or another photo.

Fareloch saves the food name and portion together as the entry description. After saving, the usual Quick Add editor supports nutrition and meal changes. Each confirmation commits all entries in one transaction. Retrying the same confirmation after a dropped response returns the existing result.

## Monitoring costs

The host pays for analysis. The dashboard at `admin.fareloch.app` uses Fareloch sign-in and restricts access to the verified `jacob@stephens.page` account. Include this account in all costs and limits. Allow the administrator to exclude it from reports.

- Show analysis count, distinct users, estimated spend and average cost per analysis for today, this month and all time.
- Chart daily usage and spend. Break down totals by account. Show each request's time, account, model, token usage, estimated cost and outcome.
- Support date and account filters and CSV export.
- Immediately email `jacob@stephens.page` for each analysis by another account. Include the account email, time, estimated cost, that account's month-to-date cost and the site-wide month-to-date cost. Omit photos and food descriptions.

## Controlling spending

The administrator can disable photo analysis per account and change these defaults from the dashboard.

| Control | Default |
| --- | --- |
| Daily analyses per account | 10 |
| Monthly budget across all accounts | USD 10 |
| Email a budget warning | 80% of budget |
| Suspend further analyses | 100% of budget |

Every request sent for analysis counts against the daily limit, even if canceled during processing. Limits reset at midnight UTC, with the next reset shown in local time. The server reserves a conservative estimate before dispatch, then uses the reported token counts and configured rates to estimate spend. Pending requests and unknown charges still occupy budget. A new request must fit the remaining budget in full.

See [why analysis and logging are separate](adr/0004-food-photo-analysis.md), [model research](photo-model-research.md) and [deployment instructions](../DEPLOYMENT.md#photo-logging-and-administration).
