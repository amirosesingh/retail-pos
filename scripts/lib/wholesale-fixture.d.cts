export function prepareFixture(
  db: { exec(query: string): Promise<unknown> },
  fixtures: {
    admin: string;
    item: string;
    shipmentId: string;
    second: string;
  },
): Promise<void>;
