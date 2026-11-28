import { describe, expect, it } from 'vitest';
import {
  AI_FAILURE_MESSAGE,
  AI_FIELDS,
  BASE_FIELDS,
  OUTPUT_FIELDS,
  pickAiErrorFields,
  processLogInput,
  toSafeEntry,
} from '../../scripts/logs/mask';

// Wszystkie wartości fikcyjne.
const SALON_ID = '7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const WITH_AI = { ai: true } as const;

const NULL_AI_FIELDS = {
  feature: null,
  code: null,
  errorName: null,
  providerStatus: null,
  providerErrorStatus: null,
  reason: null,
};

/** Wpis Cloud Run z logiem błędu wywołania modelu (kształt jak z loggera w produkcji). */
function aiEntry(payload: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: '2026-11-28T09:00:00.000Z',
    severity: 'WARNING',
    resource: { type: 'cloud_run_revision', labels: { revision_name: 'app-00042-abc', project_id: 'example-project-123' } },
    jsonPayload: {
      feature: 'business_chat',
      salonId: SALON_ID,
      code: 'AI_PROVIDER_BUSY',
      errorName: 'AI_APICallError',
      providerStatus: 429,
      providerErrorStatus: 'RESOURCE_EXHAUSTED',
      level: 'warn',
      severity: 'WARNING',
      msg: AI_FAILURE_MESSAGE,
      message: AI_FAILURE_MESSAGE,
      timestamp: '2026-11-28T09:00:00.000Z',
      ...payload,
    },
  };
}

function outputs(raw: unknown, extra: { message?: boolean } = {}): string[] {
  const input = JSON.stringify([raw]);
  return [
    ...processLogInput(input, { json: true, ai: true, ...extra }),
    ...processLogInput(input, { json: false, ai: true, ...extra }),
  ];
}

describe('pola błędu AI: wpis „[AI] Model call failed”', () => {
  it('daje dokładnie zestaw sześciu pól', () => {
    expect(pickAiErrorFields(aiEntry())).toEqual({
      feature: 'business_chat',
      code: 'AI_PROVIDER_BUSY',
      errorName: 'AI_APICallError',
      providerStatus: 429,
      providerErrorStatus: 'RESOURCE_EXHAUSTED',
      reason: null,
    });
  });

  it('z --ai wyjście JSON ma pola bazowe i pola AI w ustalonej kolejności', () => {
    const [line] = processLogInput(JSON.stringify([aiEntry({ code: 'AI_UNAVAILABLE', reason: 'missing_project' })]), {
      json: true,
      ai: true,
    });
    const parsed = JSON.parse(line!);
    expect(Object.keys(parsed)).toEqual([...BASE_FIELDS, ...AI_FIELDS]);
    expect(parsed).toEqual({
      timestamp: '2026-11-28T09:00:00.000Z',
      severity: 'WARNING',
      revision: 'app-00042-abc',
      status: null,
      method: null,
      path: null,
      latencyMs: null,
      feature: 'business_chat',
      code: 'AI_UNAVAILABLE',
      errorName: 'AI_APICallError',
      providerStatus: 429,
      providerErrorStatus: 'RESOURCE_EXHAUSTED',
      reason: 'missing_project',
    });
  });

  it('z --ai tryb tekstowy ma kolumny pól AI, pusta wartość to „-”', () => {
    const [line] = processLogInput(JSON.stringify([aiEntry({ providerErrorStatus: undefined })]), {
      json: false,
      ai: true,
    });
    expect(line!.split('\t')).toEqual([
      '2026-11-28T09:00:00.000Z',
      'WARNING',
      'app-00042-abc',
      '-',
      '-',
      '-',
      '-',
      'business_chat',
      'AI_PROVIDER_BUSY',
      'AI_APICallError',
      '429',
      '-',
      '-',
    ]);
  });

  it('z --ai i --message komunikat jest ostatnią kolumną', () => {
    const [line] = processLogInput(JSON.stringify([aiEntry()]), { json: true, ai: true, message: true });
    const parsed = JSON.parse(line!);
    expect(Object.keys(parsed)).toEqual([...BASE_FIELDS, ...AI_FIELDS, 'message']);
    expect(parsed.message).toBe(AI_FAILURE_MESSAGE);
  });

  it('przyjmuje każdy kod i każdy powód z listy', () => {
    for (const code of ['AI_UNAVAILABLE', 'AI_PROVIDER_BUSY', 'AI_PROVIDER_ERROR', 'AI_RESPONSE_BLOCKED']) {
      expect(pickAiErrorFields(aiEntry({ code })).code).toBe(code);
    }
    for (const reason of ['missing_project', 'invalid_project', 'key_file_credentials']) {
      expect(pickAiErrorFields(aiEntry({ reason })).reason).toBe(reason);
    }
  });

  it('przyjmuje typeof jako nazwę błędu (błąd niebędący Error)', () => {
    expect(pickAiErrorFields(aiEntry({ errorName: 'string' })).errorName).toBe('string');
    expect(pickAiErrorFields(aiEntry({ errorName: 'Error' })).errorName).toBe('Error');
  });

  it('status dostawcy: liczba całkowita 100–599', () => {
    const status = (providerStatus: unknown) => pickAiErrorFields(aiEntry({ providerStatus })).providerStatus;
    expect(status(100)).toBe(100);
    expect(status(599)).toBe(599);
    expect(status(99)).toBeNull();
    expect(status(600)).toBeNull();
    expect(status(429.5)).toBeNull();
    expect(status('429')).toBeNull();
    expect(status(Number.NaN)).toBeNull();
    expect(status(null)).toBeNull();
  });
});

describe('pola błędu AI: identyfikator salonu', () => {
  it('nie ma pola salonId i jego wartości na żadnym wyjściu', () => {
    for (const extra of [{}, { message: true }]) {
      for (const line of outputs(aiEntry(), extra)) {
        expect(line).not.toContain(SALON_ID);
        expect(line).not.toContain('salonId');
      }
    }
    expect(Object.keys(pickAiErrorFields(aiEntry()))).toEqual([...AI_FIELDS]);
  });

  it('identyfikator podstawiony do innego pola też nie przechodzi', () => {
    const compact = SALON_ID.replace(/-/g, '');
    for (const value of [SALON_ID, compact, `a${compact}`]) {
      expect(
        pickAiErrorFields(aiEntry({ feature: value, errorName: value, providerErrorStatus: value.toUpperCase() })),
      ).toEqual({ ...NULL_AI_FIELDS, code: 'AI_PROVIDER_BUSY', providerStatus: 429 });
    }
  });
});

describe('pola błędu AI: inny komunikat', () => {
  it('inny komunikat z `code` nie pokazuje `code`', () => {
    const raw = aiEntry({ message: 'Błąd zapisu wizyty', msg: 'Błąd zapisu wizyty' });
    expect(pickAiErrorFields(raw)).toEqual(NULL_AI_FIELDS);
    for (const line of outputs(raw)) expect(line).not.toContain('AI_PROVIDER_BUSY');
  });

  it('komunikat podobny, ale nie identyczny, nie daje pól', () => {
    for (const message of [`${AI_FAILURE_MESSAGE} `, '[ai] model call failed', `x ${AI_FAILURE_MESSAGE}`]) {
      expect(pickAiErrorFields(aiEntry({ message }))).toEqual(NULL_AI_FIELDS);
    }
  });

  it('sam `msg` z komunikatem AI nie wystarcza', () => {
    expect(pickAiErrorFields(aiEntry({ message: undefined }))).toEqual(NULL_AI_FIELDS);
  });

  it('komunikat w textPayload albo brak jsonPayload nie daje pól', () => {
    expect(pickAiErrorFields({ timestamp: '2026-11-28T09:00:00Z', textPayload: AI_FAILURE_MESSAGE })).toEqual(
      NULL_AI_FIELDS,
    );
    expect(pickAiErrorFields({ jsonPayload: 'tekst' })).toEqual(NULL_AI_FIELDS);
    expect(pickAiErrorFields({ jsonPayload: [AI_FAILURE_MESSAGE] })).toEqual(NULL_AI_FIELDS);
  });
});

describe('pola błędu AI: wartość spoza wzorca daje null, nigdy surowy tekst', () => {
  const cases: [field: string, value: unknown][] = [
    ['feature', 'Business_Chat'],
    ['feature', 'business-chat'],
    ['feature', 'chat2'],
    ['feature', 'jan.kowalski'],
    ['feature', 'anna_nowak'],
    ['feature', 'business_chat_2'],
    ['feature', 'business_chat '],
    ['feature', ''],
    ['feature', 42],
    ['code', 'AI_RESPONSE_TRUNCATED'],
    ['code', 'ai_unavailable'],
    ['code', 'AI_UNAVAILABLE '],
    ['code', 'Pani Anna Nowak'],
    ['errorName', 'Error: hasło=tajne123'],
    ['errorName', 'Anna Nowak'],
    ['errorName', 'abc123def456ghi789jkl012'],
    ['errorName', 'x'.repeat(65)],
    ['errorName', { name: 'Error' }],
    ['providerErrorStatus', 'resource_exhausted'],
    ['providerErrorStatus', 'RESOURCE EXHAUSTED'],
    ['providerErrorStatus', 'ERROR_123'],
    ['providerErrorStatus', '+48 600 100 200'],
    ['reason', 'missing project'],
    ['reason', 'MISSING_PROJECT'],
    ['reason', 'unknown_reason'],
  ];

  it.each(cases)('%s = %j → null', (field, value) => {
    const raw = aiEntry({ [field]: value });
    expect(pickAiErrorFields(raw)[field as keyof ReturnType<typeof pickAiErrorFields>]).toBeNull();
    if (typeof value === 'string' && value.length > 0) {
      for (const line of outputs(raw)) expect(line).not.toContain(value);
    }
  });
});

describe('tryb domyślny bez --ai się nie zmienia', () => {
  it('wpis AI bez flagi nie ma pól AI', () => {
    const entry = toSafeEntry(aiEntry());
    expect(Object.keys(entry!)).toEqual([...BASE_FIELDS]);
    const withMessage = toSafeEntry(aiEntry(), { message: true });
    expect(Object.keys(withMessage!)).toEqual([...OUTPUT_FIELDS]);
  });

  it('wyjście bez flagi nie zawiera wartości pól AI', () => {
    const input = JSON.stringify([aiEntry({ reason: 'missing_project' })]);
    const lines = [
      ...processLogInput(input, { json: true }),
      ...processLogInput(input, { json: false }),
      ...processLogInput(input, { json: true, message: true }),
      ...processLogInput(input, { json: false, message: true }),
    ];
    for (const line of lines) {
      for (const value of ['business_chat', 'AI_PROVIDER_BUSY', 'AI_APICallError', 'RESOURCE_EXHAUSTED', 'missing_project', SALON_ID]) {
        expect(line).not.toContain(value);
      }
    }
    expect(JSON.parse(processLogInput(input, { json: true })[0]!)).not.toHaveProperty('code');
    expect(processLogInput(input, { json: false })[0]!.split('\t')).toHaveLength(BASE_FIELDS.length);
  });

  it('z --ai wpis bez komunikatu AI ma pola AI równe null', () => {
    const entry = toSafeEntry(aiEntry({ message: 'Inny wpis' }), WITH_AI);
    expect(Object.keys(entry!)).toEqual([...BASE_FIELDS, ...AI_FIELDS]);
    expect(entry).toMatchObject(NULL_AI_FIELDS);
  });
});
