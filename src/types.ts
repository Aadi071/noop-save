/** What happened to a value. Each kind can be allowed in the config file. */
export const KINDS = {
  wiped: "value wiped",
  blank: "empty value became another empty value",
  filled: "empty value was filled in",
  day: "day moved",
  time: "time changed",
  type: "type changed",
  text: "text rewritten, same words",
  newline: "line breaks written differently",
  format: "same value, written differently",
  rounded: "number rounded",
  order: "order changed",
  recreated: "rows were made again, with new ids",
  changed: "value changed",
} as const;
export type Kind = keyof typeof KINDS;

/** One value that is not the same anymore. `before` or `after` is undefined when the field was missing. */
export interface FieldChange {
  /** Such as `customer.phone` or `items[2].price`. */
  field: string;
  kind: Kind;
  before?: unknown;
  after?: unknown;
}

export interface Change extends FieldChange {
  /** Whether pressing Save changed it, or only opening the page. */
  when: "save" | "open";
  /** The time zones in which it was seen. */
  timezones: string[];
}

export interface FormResult {
  /** Address of the edit page. */
  page: string;
  /** Address of the record. Null when none was given: then the request was compared with the data that the page loaded. */
  record: string | null;
  /** "unchecked" means that nothing is known about this form. */
  status: "same" | "changed" | "unchecked";
  /** Why it is the same, or why it could not be checked. */
  reason: string;
  changes: Change[];
  /** Fields that changed as expected, such as `updatedAt`. */
  expected: string[];
  /** The time zones in which the form was checked. */
  timezones: string[];
  /** Whether every time zone started from the same record. Only then "only in Asia/Kolkata" can be said. */
  comparable: boolean;
  /** Whether the record is as it was before. Null when it cannot be known. */
  restored: boolean | null;
}

export interface Report {
  baseUrl: string;
  forms: FormResult[];
  notes: string[];
}

export interface Form {
  /** The edit page of one record, such as `/invoices/12/edit`. */
  page: string;
  /** Where the record can be read as JSON, such as `/api/invoices/12`, or `<reader>:<target>` for a reader of your own. */
  record?: string;
  /** Name of the Save button, or a selector that starts with `css=`. False for a form that saves by itself. Default: "Save". */
  save?: string | false;
  /** Name of the button that has to be pressed after Save. */
  confirm?: string;
  /** Selector of something that is only there when the form is filled. */
  ready?: string;
  /** Fields that may change, next to the ones for all forms. */
  ignore?: string[];
}

/** Reads records from somewhere else, such as the database. */
export interface RecordReader {
  /** The part before the colon in `"record": "sqlite:invoices/12"`. */
  name: string;
  /** Read one stored record as plain JSON. */
  read(target: string): Promise<unknown>;
  /** Put the original back. */
  restore?(target: string, original: unknown): Promise<void>;
}

/** A problem the user can fix. Shown without a stack trace. */
export class SetupError extends Error {}
