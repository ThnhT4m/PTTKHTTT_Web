export async function up(knex) {
  await knex.schema.alterTable('payments', (table) => {
    table.string('provider', 20).notNullable().defaultTo('SANDBOX');
    table.jsonb('qr_details');
    table.string('provider_transaction_id', 100).unique();
  });
  await knex.schema.createTable('payment_webhook_events', (table) => {
    table.string('id', 100).primary();
    table.uuid('payment_id').references('id').inTable('payments');
    table.jsonb('payload').notNullable();
    table.string('result', 30).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex) {
  await knex.schema.dropTable('payment_webhook_events');
  await knex.schema.alterTable('payments', (table) => {
    table.dropColumn('provider_transaction_id');
    table.dropColumn('qr_details');
    table.dropColumn('provider');
  });
}
