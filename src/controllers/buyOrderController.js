import { supabase } from '../db/supabaseClient.js';
import * as zerodhaService from '../services/zerodhaService.js';
import * as angelService from '../services/angelOneService.js';
import { fetchAllRows } from '../db/queries.js';
import { getSurveillanceRestrictionForOrder } from '../utils/surveillanceRestriction.js';
import { getIndiaDateString } from '../utils/indiaDate.js';

const ALLOWED_ACCOUNTS = ['PM', 'PDM', 'PSM'];
const ALLOWED_BROKERS = ['zerodha', 'angel'];
const ALLOWED_ORDER_TYPES = ['LIMIT', 'MARKET'];
const ALLOWED_TRANSACTION_TYPES = ['BUY', 'SELL'];
let openPositionSyncInProgress = false;

export async function getStockMaster(req, res) {
  try {
    // Use fetchAllRows to page through the table and return all rows (no 1000-row cap)
    const { data, error } = await fetchAllRows(supabase, 'stock_master', {
      select: 'stock_name, symbol_token, exchange',
      order: { column: 'stock_name', ascending: true },
      chunkSize: 1000 // use 1000-row chunks so pagination continues correctly
    });

    if (error) {
      return res.status(500).json({ error: error.message || 'Failed to fetch stock master' });
    }

    res.json({ stocks: (data || []).map((row) => ({ name: row.stock_name, token: row.symbol_token, exchange: row.exchange || '' })) });
  } catch (err) {
    console.error('[BuyOrder] getStockMaster error:', err.message);
    res.status(500).json({ error: err.message || 'Internal error' });
  }
}

export async function getStockMasterFull(req, res) {
  try {
    const { data, error } = await fetchAllRows(
      supabase,
      'stock_master',
      {
        select: '*',
        order: { column: 'stock_name', ascending: true }
      }
    );

    if (error) {
      return res.status(500).json({
        error: error.message
      });
    }

    res.json({
      data: data || []
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: err.message
    });
  }
}

export async function getStockDetailStockSuggestions(req, res) {
  try {
    const search = String(req.query.search || '').trim()

    if (!search) {
      return res.json({ stocks: [] })
    }

    const { data, error } = await fetchAllRows(supabase, 'stock_mapping', {
      select: 'stock_name',
      filters: [(query) => query.ilike('stock_name', `%${search}%`)],
      order: { column: 'stock_name', ascending: true },
      limit: 20,
    })

    if (error) {
      return res.status(500).json({ error: error.message || 'Failed to fetch stock suggestions' })
    }

    res.json({ stocks: (data || []).map((row) => row.stock_name).filter(Boolean) })
  } catch (err) {
    console.error('[BuyOrder] getStockDetailStockSuggestions error:', err.message)
    res.status(500).json({ error: err.message || 'Internal error' })
  }
}

export async function getStockDetails(req, res) {
  try {
    const stockName = String(req.query.stock_name || '').trim()
    const status = String(req.query.status || 'open').trim().toLowerCase()

    if (!stockName) {
      return res.status(400).json({ error: 'stock_name is required' })
    }

    if (!['open', 'close'].includes(status)) {
      return res.status(400).json({ error: 'status must be open or close' })
    }

    const [{ data: mappingRows, error: mappingError }, { data: transactions, error: transactionError }] = await Promise.all([
      fetchAllRows(supabase, 'stock_mapping', {
        select: 'stock_name, cmp',
        filter: { stock_name: stockName },
        limit: 1,
      }),
      fetchAllRows(supabase, 'stock_transactions', {
        select: 'quantity, buy_price, sell_price, sell_date',
        filters: [
          (query) => query.eq('stock_name', stockName),
          (query) => status === 'open' ? query.is('sell_date', null) : query.not('sell_date', 'is', null),
        ],
        chunkSize: 1000,
      }),
    ])

    if (mappingError) {
      return res.status(500).json({ error: mappingError.message || 'Failed to fetch stock mapping' })
    }

    if (transactionError) {
      return res.status(500).json({ error: transactionError.message || 'Failed to fetch stock transactions' })
    }

    const mapping = mappingRows?.[0]
    if (!mapping) {
      return res.status(404).json({ error: 'Stock not found in stock_mapping' })
    }

    const totals = (transactions || []).reduce((result, transaction) => {
      const quantity = Number(transaction.quantity) || 0
      const buyPrice = Number(transaction.buy_price) || 0
      const sellPrice = Number(transaction.sell_price) || 0

      result.quantity += quantity
      result.buyValue += quantity * buyPrice
      result.sellValue += quantity * sellPrice
      return result
    }, { quantity: 0, buyValue: 0, sellValue: 0 })

    const avgBuyPrice = totals.quantity > 0 ? totals.buyValue / totals.quantity : 0
    const avgSellPrice = totals.quantity > 0 ? totals.sellValue / totals.quantity : 0
    const currentPrice = Number(mapping.cmp) || 0
    const pnl = status === 'open'
      ? (currentPrice * totals.quantity) - totals.buyValue
      : totals.sellValue - totals.buyValue
    const pnlPercent = totals.buyValue > 0 ? (pnl / totals.buyValue) * 100 : 0

    res.json({
      stock_name: mapping.stock_name,
      status,
      total_quantity: totals.quantity,
      total_invested_value: totals.buyValue,
      avg_buy_price: avgBuyPrice,
      avg_sell_price: status === 'close' ? avgSellPrice : null,
      cmp: status === 'open' ? currentPrice : null,
      total_sell_value: status === 'close' ? totals.sellValue : null,
      total_market_value: status === 'open' ? currentPrice * totals.quantity : null,
      total_pnl: pnl,
      pnl_percent: pnlPercent,
    })
  } catch (err) {
    console.error('[BuyOrder] getStockDetails error:', err.message)
    res.status(500).json({ error: err.message || 'Internal error' })
  }
}

export async function getStockMasterDetails(req, res) {
  try {
    const stockName = String(req.query.stock_name || '').trim()

    if (!stockName) {
      return res.status(400).json({ error: 'stock_name is required' })
    }

    const { data, error } = await fetchAllRows(supabase, 'stock_master', {
      select: 'stock_name, industry, sector, category, macro_sector, known_sector, basic_industry, isin, s_broad_sector, s_sector, s_broad_industry, s_industry',
      filter: { stock_name: stockName },
      limit: 1,
    })

    if (error) {
      return res.status(500).json({ error: error.message || 'Failed to fetch stock master details' })
    }

    if (!data?.[0]) {
      return res.status(404).json({ error: 'Stock not found in stock_master' })
    }

    res.json(data[0])
  } catch (err) {
    console.error('[BuyOrder] getStockMasterDetails error:', err.message)
    res.status(500).json({ error: err.message || 'Internal error' })
  }
}

export async function getStockTransactions(req, res) {
  try {
    const stockName = String(req.query.stock_name || '').trim()
    const status = String(req.query.status || 'open').trim().toLowerCase()

    if (!stockName) {
      return res.status(400).json({ error: 'stock_name is required' })
    }

    if (!['open', 'close'].includes(status)) {
      return res.status(400).json({ error: 'status must be open or close' })
    }

    const { data, error } = await fetchAllRows(supabase, 'stock_transactions', {
      select: '*',
      filters: [
        (query) => query.eq('stock_name', stockName),
        (query) => status === 'open' ? query.is('sell_date', null) : query.not('sell_date', 'is', null),
      ],
      order: { column: 'buy_date', ascending: true },
      chunkSize: 1000,
    })

    if (error) {
      return res.status(500).json({ error: error.message || 'Failed to fetch stock transactions' })
    }

    res.json({ stock_name: stockName, status, transactions: data || [] })
  } catch (err) {
    console.error('[BuyOrder] getStockTransactions error:', err.message)
    res.status(500).json({ error: err.message || 'Internal error' })
  }
}

export async function getSymbolToken(req, res) {
  try {
    const { stock_name, exchange } = req.query;

    if (!stock_name || !exchange) {
      return res.status(400).json({
        error: 'stock_name and exchange are required'
      });
    }
    console.log('stock_name:', stock_name)
console.log('exchange:', exchange)

   const { data, error } = await supabase
  .from('stock_symbols')
  .select('symbol_token,name,exchange')
  .eq('name', stock_name)
  .eq('exchange', exchange.toUpperCase())
  .limit(1)
console.log('Matched rows:', data)
    if (error) {
      return res.status(500).json({
        error: error.message
      });
    }

    res.json({
      symbol_token: data?.[0]?.symbol_token || ''
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: err.message
    });
  }
}

export async function placeBuyOrder(req, res) {
  try {
    const { account_name, broker, symbol, quantity, order_type, transaction_type, price } = req.body;

    if (!account_name || !broker || !symbol || !quantity || !order_type || !transaction_type) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    if (!ALLOWED_ACCOUNTS.includes(account_name)) {
      return res.status(400).json({ error: 'Invalid account name' });
    }

    if (!ALLOWED_BROKERS.includes(broker.toLowerCase())) {
      return res.status(400).json({ error: 'Invalid broker' });
    }

    if (!ALLOWED_ORDER_TYPES.includes(order_type.toUpperCase())) {
      return res.status(400).json({ error: 'Invalid order type' });
    }

    if (!ALLOWED_TRANSACTION_TYPES.includes(transaction_type.toUpperCase())) {
      return res.status(400).json({ error: 'Invalid transaction type' });
    }

    if (Number(quantity) <= 0) {
      return res.status(400).json({ error: 'Quantity must be greater than zero' });
    }

    if (order_type.toUpperCase() === 'LIMIT' && (!price || Number(price) <= 0)) {
      return res.status(400).json({ error: 'Limit price is required for LIMIT orders' });
    }

    const surveillanceRestriction = await getSurveillanceRestrictionForOrder({
      symbol,
      orderType: order_type.toUpperCase(),
    });

    if (surveillanceRestriction.isRestricted) {
      return res.status(400).json({ error: surveillanceRestriction.message });
    }

    let result;
    if (broker.toLowerCase() === 'zerodha') {
      const accountId = account_name;
      if (transaction_type.toUpperCase() === 'BUY') {
        result = await zerodhaService.placeBuyOrder(accountId, symbol, Number(quantity), order_type.toUpperCase(), Number(price));
      } else {
        result = await zerodhaService.placeSellOrder(accountId, symbol, Number(quantity), Number(price || 0));
      }
    } else {
      const { data: tokenData, error: tokenError } = await supabase
        .from('stock_master')
        .select('symbol_token')
        .eq('stock_name', symbol)
        .limit(1)
        .single();

      if (tokenError || !tokenData || !tokenData.symbol_token) {
        return res.status(400).json({ error: 'Angel One symbol token is missing for the selected stock in stock_master' });
      }

      result = await angelService.placeBuyOrder(symbol, tokenData.symbol_token.trim(), Number(quantity), order_type.toUpperCase(), Number(price));
    }

    if (result.success) {
      return res.json({ success: true, order_id: result.order_id, result });
    }

    return res.status(500).json({ error: 'Order placement failed' });
  } catch (err) {
    console.error('[BuyOrder] placeBuyOrder error:', err.message);
    res.status(500).json({ error: err.message || 'Internal error' });
  }
}

export async function getOpenPositions(req, res) {
  try {
    // Fetch all equity positions from today
    const today = getIndiaDateString();
    const { data: positions, error } = await fetchAllRows(supabase, 'equity_positions', {
      select: 'id, broker, account_id, symbol, quantity, average_price, last_price, position_date',
      filters: [(q) => q.gte('position_date', today)],
      order: { column: 'position_date', ascending: false }
    });

    if (error) {
      return res.status(500).json({ error: error.message || 'Failed to fetch positions' });
    }

    if (!positions || positions.length === 0) {
      return res.json({ positions: [] });
    }

    // Format positions with PnL calculation
    const { data: openTransactions, error: txError } = await fetchAllRows(supabase, 'stock_transactions', {
      select: 'id, account_name, stock_name, quantity',
      filters: [(q) => q.is('sell_date', null)],
      chunkSize: 1000,
    });

    if (txError) {
      console.error('[BuyOrder] Failed to fetch open transactions for position mapping:', txError.message);
    }

    const transactionIdMap = new Map();
    if (!txError && openTransactions) {
      openTransactions.forEach((tx) => {
        const key = `${String(tx.account_name || '').toLowerCase()}::${String(tx.stock_name || '').toLowerCase()}::${Number(tx.quantity || 0)}`;
        if (!transactionIdMap.has(key)) {
          transactionIdMap.set(key, tx.id);
        }
      });
    }

    const formattedPositions = positions.map(pos => {
      // Use last_price from equity_positions, fall back to average_price if not available
      const ltp = parseFloat(pos.last_price) || parseFloat(pos.average_price) || 0;
      const avgPrice = parseFloat(pos.average_price) || 0;
      const qty = parseFloat(pos.quantity) || 0;
      
      const invested = qty * avgPrice;
      const current = qty * ltp;
      const pnl = current - invested;
      const pnlPercent = invested > 0 ? (pnl / invested) * 100 : 0;

      const txKey = `${String(pos.account_id || '').toLowerCase()}::${String(pos.symbol || '').toLowerCase()}::${qty}`;
      const transactionId = transactionIdMap.get(txKey) || null;

      return {
        id: pos.id,
        transaction_id: transactionId,
        broker: (pos.broker || 'unknown').charAt(0).toUpperCase() + (pos.broker || 'unknown').slice(1),
        account: pos.account_id || 'N/A',
        symbol: pos.symbol,
        stock_name: pos.symbol,
        quantity: qty,
        entry_price: avgPrice,
        ltp: ltp,
        pnl: Math.round(pnl * 100) / 100,
        pnl_percent: Math.round(pnlPercent * 100) / 100,
        invested: Math.round(invested * 100) / 100,
        current: Math.round(current * 100) / 100
      };
    });

    res.json({ positions: formattedPositions });
  } catch (err) {
    console.error('[BuyOrder] getOpenPositions error:', err.message);
    res.status(500).json({ error: err.message || 'Internal error' });
  }
}

export async function savePositionsToTransactionsInternal(today) {
  const { data: positions, error: posErr } = await fetchAllRows(supabase, 'equity_positions', {
    select: 'id, broker, account_id, symbol, isin, quantity, average_price, last_price, position_date, exchange',
    filters: [(q) => q.eq('position_date', today)]
  });

  if (posErr) {
    return { ok: false, status: 500, error: posErr.message || 'Failed to fetch positions' };
  }

  if (!positions || positions.length === 0) {
    return { ok: true, inserted: 0, message: 'No positions to save' };
  }

  const rowsToInsert = [];
  const missingPrice = [];
  const skippedAccounts = [];

  for (const pos of positions) {
    const account_id = pos.account_id;

    if (!account_id) {
      skippedAccounts.push({ id: pos.id, symbol: pos.symbol });
      continue;
    }

    if (pos.average_price == null) {
      missingPrice.push({ id: pos.id, symbol: pos.symbol, account_id });
      continue;
    }

    const account_name = account_id === 'P811882' ? 'PM' : account_id;
    const account_type = 'regular';
    const equity_type = account_id === 'P811882' ? 'etf' : 'stock';
    const buy_date = pos.position_date;
    const buy_price = Number(pos.average_price);
    const quantity = pos.quantity != null ? Math.round(Number(pos.quantity)) : 0;
    const broker_name = pos.broker || null;

    let stock_name = pos.symbol || '';
    try {
      const { data: symData, error: symErr } = await supabase
        .from('stock_symbols')
        .select('symbol_token')
        .eq('symbol', pos.symbol)
        .eq('exchange', pos.exchange)
        .limit(1)
        .single();

      if (!symErr && symData && symData.symbol_token != null) {
        const token = String(symData.symbol_token);
        const { data: masterData, error: masterErr } = await supabase
          .from('stock_master')
          .select('stock_name')
          .eq('symbol_token', token)
          .limit(1)
          .single();
        if (!masterErr && masterData && masterData.stock_name) {
          stock_name = masterData.stock_name;
        }
      }
    } catch (e) {
      // ignore mapping error and fallback to symbol with suffix removal
    }

    if (stock_name) {
      stock_name = stock_name.toString().trim().split('-')[0].trim();
    }

    rowsToInsert.push({
      account_name,
      account_type,
      equity_type,
      buy_date,
      sell_date: null,
      quantity,
      buy_price,
      sell_price: null,
      stock_name,
      broker_name,
    });
  }

  if (missingPrice.length > 0) {
    return { ok: false, status: 400, error: 'Missing average_price for some positions', missing: missingPrice };
  }

  if (rowsToInsert.length === 0) {
    return { ok: true, inserted: 0, skipped: skippedAccounts.length, message: 'No valid positions to insert' };
  }

  const { data: existingTransactions, error: fetchErr } = await supabase
    .from('stock_transactions')
    .select('id, account_name, equity_type, buy_date, stock_name, broker_name, quantity, buy_price');

  if (fetchErr) {
    console.error('[BuyOrder] Failed to fetch existing transactions:', fetchErr.message);
    return { ok: false, status: 500, error: 'Failed to check for duplicates' };
  }

  const rowsToInsertFiltered = [];
  const duplicates = [];
  const updatedRows = [];

  for (const row of rowsToInsert) {
    const matchingExisting = (existingTransactions || []).find((existing) => {
      return existing.account_name === row.account_name
        && existing.equity_type === row.equity_type
        && existing.buy_date === row.buy_date
        && existing.stock_name === row.stock_name
        && existing.broker_name === row.broker_name;
    });

    if (matchingExisting) {
      const existingQuantity = Number(matchingExisting.quantity || 0);
      const incomingQuantity = Number(row.quantity || 0);
      const newQuantity = existingQuantity + incomingQuantity;

      if (newQuantity > existingQuantity) {
        const { error: updateError } = await supabase
          .from('stock_transactions')
          .update({
            quantity: newQuantity,
            buy_price: ((Number(matchingExisting.buy_price || 0) * existingQuantity) + (Number(row.buy_price || 0) * incomingQuantity)) / newQuantity,
            updated_at: new Date().toISOString(),
          })
          .eq('id', matchingExisting.id);

        if (updateError) {
          console.error('[BuyOrder] Failed to update existing transaction:', updateError.message);
        } else {
          updatedRows.push({ id: matchingExisting.id, quantity: newQuantity });
          duplicates.push(row);
        }
      } else {
        duplicates.push(row);
      }
    } else {
      rowsToInsertFiltered.push(row);
    }
  }

  if (rowsToInsertFiltered.length === 0 && updatedRows.length === 0) {
    return { ok: true, inserted: 0, skipped: skippedAccounts.length, duplicates: duplicates.length, message: 'All positions already exist (duplicates)' };
  }

  try {
    let insertedCount = 0;

    for (const row of rowsToInsertFiltered) {
      const { error: insertError } = await supabase
        .from('stock_transactions')
        .insert([row]);

      if (insertError) {
        if (String(insertError.message || '').includes('duplicate') || String(insertError.message || '').includes('unique')) {
          console.warn('[BuyOrder] Skipping insert due to duplicate open transaction constraint:', insertError.message);
          continue;
        }

        console.error('[BuyOrder] Failed to insert transaction row:', insertError.message);
        throw insertError;
      }

      insertedCount += 1;
    }

    return {
      ok: true,
      inserted: insertedCount,
      updated: updatedRows.length,
      skipped: skippedAccounts.length,
      duplicates: duplicates.length
    };
  } catch (e) {
    console.error('[BuyOrder] savePositionsToTransactions unexpected error:', e && e.message ? e.message : e);
    return { ok: false, status: 500, error: e && e.message ? e.message : 'Unexpected error while inserting transactions' };
  }
}

export async function savePositionsToTransactions(req, res) {
  try {
    const today = getIndiaDateString();
    const result = await savePositionsToTransactionsInternal(today);

    if (!result.ok) {
      return res.status(result.status || 500).json(result);
    }

    return res.json(result);
  } catch (err) {
    console.error('[BuyOrder] savePositionsToTransactions error:', err.message);
    res.status(500).json({ error: err.message || 'Internal error' });
  }
}

export async function runOpenPositionSync() {
  if (openPositionSyncInProgress) {
    return {
      status: 409,
      body: { success: false, message: 'An open positions sync is already in progress' }
    };
  }

  openPositionSyncInProgress = true;
  try {
    const today = getIndiaDateString();
    const syncResults = [];
    const zerodhaAccounts = ['PM', 'PDM', 'PSM'];

    for (const accountId of zerodhaAccounts) {
      const result = await zerodhaService.fetchAndAggregateTradesForAccount(accountId);
      syncResults.push({ broker: 'zerodha', account: accountId, ...result });
    }

    const angelResult = await angelService.fetchTodayBuyTrades();
    const angelAccount = process.env.ANGEL_CLIENT_ID || 'angel';
    syncResults.push({ broker: 'angel', account: angelAccount, ...angelResult });

    const successCount = syncResults.filter((item) => item.success).length;
    const failureCount = syncResults.length - successCount;
    const response = {
      success: failureCount === 0,
      summary: syncResults.map((item) => ({
        broker: item.broker,
        account: item.account,
        success: item.success,
        message: item.message,
        inserted: item.inserted || 0,
        updated: item.updated || 0
      }))
    };

    if (failureCount > 0) {
      response.partial = successCount > 0;
      response.errors = syncResults
        .filter((item) => !item.success)
        .map((item) => ({ broker: item.broker, account: item.account, message: item.message }));
    }

    if (successCount === 0) {
      return {
        status: 500,
        body: { success: false, message: 'All broker syncs failed', ...response }
      };
    }

    try {
      const { refreshAngelPositionSubscriptions } = await import('../services/angelLiveService.js');
      await refreshAngelPositionSubscriptions();
    } catch (refreshErr) {
      console.error('[BuyOrder] refreshAngelPositionSubscriptions error:', refreshErr.message);
    }

    const saveResult = await savePositionsToTransactionsInternal(today);
    if (!saveResult.ok) {
      return {
        status: saveResult.status || 500,
        body: {
          success: false,
          ...response,
          save: saveResult,
          error: saveResult.error || 'Failed to save positions'
        }
      };
    }

    response.success = true;
    response.save = saveResult;
    response.inserted = saveResult.inserted || 0;
    response.duplicates = saveResult.duplicates || 0;
    response.skipped = saveResult.skipped || 0;
    response.message = saveResult.inserted > 0
      ? `Synced positions from brokers and saved ${saveResult.inserted} transaction${saveResult.inserted === 1 ? '' : 's'}`
      : saveResult.duplicates > 0
        ? `Synced positions from brokers; ${saveResult.duplicates} duplicate${saveResult.duplicates === 1 ? '' : 's'} skipped`
        : 'Synced positions from brokers; no new transactions were created';

    return { status: 200, body: response };
  } finally {
    openPositionSyncInProgress = false;
  }
}

export async function syncOpenPositions(req, res) {
  try {
    const result = await runOpenPositionSync();
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[BuyOrder] syncOpenPositions error:', err.message);
    return res.status(500).json({ error: err.message || 'Internal error' });
  }
}
