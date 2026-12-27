# Writing a reader

A reader gets a record from somewhere else than an address, such as the database. It sees fields that the API hides. It is a module whose default export is a reader, or a list of them. It runs with the rights of the command, so only use readers that you trust.

```ts
interface RecordReader {
  name: string;
  read(target: string): Promise<unknown>;
  restore?(target: string, original: unknown): Promise<void>;
}
```

```json
{
  "baseUrl": "http://localhost:3000",
  "readers": ["./sqlite-reader.mjs"],
  "forms": [{ "page": "/invoices/12/edit", "record": "sqlite:invoices/12" }]
}
```

**`name`** is the part before the colon in `record`. Letters, digits, `-` and `_`.

**`read`** gets the part after the colon, and returns the record as plain data. It is turned into JSON first, so a `Date` becomes text. Read it fresh every time: it is called several times for each check. Throw when the record does not exist, because an empty answer would look like a record without fields.

**`restore`** puts the original back. It gets what `read` returned, as JSON. When a reader has it, the `restore` command in the config is not used for its records. Afterwards the record is read again and compared.

[`examples/sqlite-reader.mjs`](../examples/sqlite-reader.mjs) is a small, complete example.
