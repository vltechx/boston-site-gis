// The daily caps' counts in DynamoDB, shared by every copy of the Lambda function. Each count is
// one item, { pk: "2026-12-25#mcp#all", n: 17, expiresAt }, added to with a conditional update,
// so it never passes its limit; DynamoDB's TTL deletes it after expiresAt. Several counts are
// updated in one transaction, all or none.
import { DynamoDBClient, TransactWriteItemsCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import type { Counter, CounterStore } from './dailyCaps.ts';

/** The calls this store makes, so tests can pass a fake client. */
type Client = Pick<DynamoDBClient, 'send'>;

const errorName = (err: unknown) => (err as { name?: string }).name;

export class DynamoCounterStore implements CounterStore {
  constructor(
    private readonly table: string,
    // Few retries: a request shouldn't wait long on its count.
    private readonly client: Client = new DynamoDBClient({ maxAttempts: 2 }),
  ) {}

  private update(c: Counter, expiresAt: number) {
    return {
      TableName: this.table,
      Key: { pk: { S: c.key } },
      UpdateExpression: 'ADD n :one SET expiresAt = if_not_exists(expiresAt, :exp)',
      ConditionExpression: 'attribute_not_exists(n) OR n < :limit',
      ExpressionAttributeValues: { ':one': { N: '1' }, ':limit': { N: String(c.limit) }, ':exp': { N: String(expiresAt) } },
    };
  }

  async take(counters: Counter[], expiresAt: number): Promise<number> {
    if (counters.length === 1) {
      try {
        await this.client.send(new UpdateItemCommand(this.update(counters[0]!, expiresAt)));
        return -1;
      } catch (err) {
        if (errorName(err) === 'ConditionalCheckFailedException') return 0;
        throw err;
      }
    }
    // Requests at the same moment update the same totals; DynamoDB cancels one of two clashing
    // transactions, so a clash is tried again rather than treated as a failure.
    for (let attempt = 1; ; attempt++) {
      try {
        await this.client.send(
          new TransactWriteItemsCommand({ TransactItems: counters.map((c) => ({ Update: this.update(c, expiresAt) })) }),
        );
        return -1;
      } catch (err) {
        if (errorName(err) !== 'TransactionCanceledException') throw err;
        const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
        const full = reasons.findIndex((r) => r.Code === 'ConditionalCheckFailed');
        if (full !== -1) return full;
        if (attempt >= 3 || !reasons.some((r) => r.Code === 'TransactionConflict')) throw err;
        await Bun.sleep(20 * attempt + Math.random() * 30);
      }
    }
  }
}
