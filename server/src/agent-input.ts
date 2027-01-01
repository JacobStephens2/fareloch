import Ajv from 'ajv';
import { requestSchemas, schemas } from './openapi.js';
import { weightDateError } from './weight-measurement.js';

// Use the published request bodies for delegated writes. Login clients retain
// their legacy input conventions, including numeric strings and nullable fields.
const ajv = new Ajv({ ownProperties: true });
ajv.addFormat('date', value => !weightDateError(value, true));
ajv.addKeyword('components');
const validators = new Map([...requestSchemas].map(([operation, schema]) => [
  operation, ajv.compile({ ...schema, components: { schemas } }),
]));

export function validateInput(operation: string, body: unknown, params?: Record<string, string>) {
  if (params?.date && weightDateError(params.date, true)) return 'Expected a valid calendar date.';
  if (params?.id && (!/^[1-9][0-9]*$/.test(params.id) || !Number.isSafeInteger(Number(params.id)))) {
    return 'Expected a positive integer ID.';
  }
  const validate = validators.get(operation);
  if (!validate) return;
  if (!validate(body)) return ajv.errorsText(validate.errors, { dataVar: 'body' });
}
