import { jest } from '@jest/globals';

const mockSupabase = {
  from: jest.fn(),
};

const mockZerodhaService = {
  placeSellOrder: jest.fn(),
};

const mockAngelService = {
  placeSellOrder: jest.fn(),
  login: jest.fn(),
  sessionData: {},
  invalidateSession: jest.fn(),
  getAngelStatus: jest.fn(() => ({ ok: true })),
};

const mockSurveillanceRestriction = {
  getSurveillanceRestrictionForOrder: jest.fn(),
};

const mockBuildSellSettlementPlan = jest.fn();
const mockFetchAllRows = jest.fn();

jest.unstable_mockModule('../db/supabaseClient.js', () => ({
  supabase: mockSupabase,
}));

jest.unstable_mockModule('../db/queries.js', () => ({
  fetchAllRows: mockFetchAllRows,
  deleteRows: jest.fn(),
}));

jest.unstable_mockModule('../services/zerodhaService.js', () => ({
  ...mockZerodhaService,
}));

jest.unstable_mockModule('../services/angelOneService.js', () => ({
  ...mockAngelService,
}));

jest.unstable_mockModule('../services/angelLiveService.js', () => ({
  getLivePrice: jest.fn(),
  subscribeSingleStock: jest.fn(),
  fetchFreshLivePrice: jest.fn(),
}));

jest.unstable_mockModule('../services/sellSettlementService.js', () => ({
  buildSellSettlementPlan: mockBuildSellSettlementPlan,
}));

jest.unstable_mockModule('../utils/surveillanceRestriction.js', () => ({
  getSurveillanceRestrictionForOrder: mockSurveillanceRestriction.getSurveillanceRestrictionForOrder,
}));

const {
  placeSellOrder,
  getLivePrice,
  getStockInsight,
  updateStockInsightTransaction,
  deleteStockInsightTransaction,
} = await import('./orderController.js');

function createQueryBuilder(result) {
  const builder = {};
  builder.eq = jest.fn().mockReturnValue(builder);
  builder.is = jest.fn().mockReturnValue(builder);
  builder.order = jest.fn().mockReturnValue(builder);
  builder.limit = jest.fn().mockResolvedValue(result);
  builder.single = jest.fn().mockResolvedValue(result);
  builder.range = jest.fn().mockResolvedValue(result);
  return builder;
}

describe('placeSellOrder transaction resolution', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchAllRows.mockResolvedValue({ data: [], error: null });
    mockBuildSellSettlementPlan.mockReturnValue({ updatePayload: {}, remainingRow: null });
    mockSurveillanceRestriction.getSurveillanceRestrictionForOrder.mockResolvedValue({ isRestricted: false });
  });

  it('accepts numeric transaction_ids from the sell UI', async () => {
    mockSupabase.from.mockImplementation((table) => {
      if (table === 'stock_transactions') {
        const transactionQuery = createQueryBuilder({ data: [{ id: 12382 }], error: null });
        return {
          select: jest.fn().mockReturnValue(transactionQuery),
          update: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ error: null }),
          }),
          insert: jest.fn().mockResolvedValue({ error: null }),
        };
      }

      if (table === 'broker_orders') {
        return {
          insert: jest.fn().mockResolvedValue({ error: null }),
        };
      }

      if (table === 'equity_positions') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                eq: jest.fn().mockResolvedValue({ data: [], error: null }),
              }),
            }),
          }),
          delete: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ error: null }),
          }),
        };
      }

      if (table === 'stock_master') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              limit: jest.fn().mockResolvedValue({
                data: [{ symbol_token: '12345', exchange: 'NSE' }],
                error: null,
              }),
            }),
          }),
        };
      }

      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue({ data: [], error: null }),
          }),
        }),
        update: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ error: null }),
        }),
      };
    });

    mockZerodhaService.placeSellOrder.mockResolvedValue({ success: true, order_id: 'order-1' });
    mockAngelService.placeSellOrder.mockResolvedValue({ success: true, order_id: 'order-2' });

    const req = {
      body: {
        broker: 'zerodha',
        account_id: 'PDM',
        symbol: 'ADSL',
        quantity: 1,
        transaction_id: 12382,
        order_type: 'MARKET',
      },
    };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await placeSellOrder(req, res);

    expect(res.status).not.toHaveBeenCalledWith(409);
    expect(mockZerodhaService.placeSellOrder).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('forwards the selected exchange for BSE sell orders', async () => {
    mockSupabase.from.mockImplementation((table) => {
      if (table === 'stock_transactions') {
        const transactionQuery = createQueryBuilder({ data: [{ id: 12382 }], error: null });
        return {
          select: jest.fn().mockReturnValue(transactionQuery),
          update: jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) }),
          insert: jest.fn().mockResolvedValue({ error: null }),
        };
      }

      if (table === 'broker_orders') {
        return { insert: jest.fn().mockResolvedValue({ error: null }) };
      }

      if (table === 'equity_positions') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                eq: jest.fn().mockResolvedValue({ data: [], error: null }),
              }),
            }),
          }),
          delete: jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) }),
        };
      }

      if (table === 'stock_master') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              limit: jest.fn().mockResolvedValue({
                data: [{ symbol_token: '12345', exchange: 'BSE' }],
                error: null,
              }),
            }),
          }),
        };
      }

      return { select: jest.fn() };
    });

    mockZerodhaService.placeSellOrder.mockResolvedValue({ success: true, order_id: 'bse-order-1' });

    const req = {
      body: {
        broker: 'zerodha',
        account_id: 'PDM',
        symbol: 'AXTEL',
        quantity: 1,
        transaction_id: 12382,
        order_type: 'LIMIT',
        price: 100,
        exchange: 'BSE',
      },
    };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await placeSellOrder(req, res);

    expect(mockZerodhaService.placeSellOrder).toHaveBeenCalledWith(
      'PDM', 'AXTEL', 1, 'LIMIT', 100, 'BSE'
    );
  });

  it('blocks market sell orders for trade-to-trade surveillance stocks', async () => {
    mockSurveillanceRestriction.getSurveillanceRestrictionForOrder.mockResolvedValue({
      isRestricted: true,
      message: 'Please place a limit order for ABC because it is in the Trade-to-Trade category.',
    });

    const req = {
      body: {
        broker: 'zerodha',
        account_id: 'PDM',
        symbol: 'ABC',
        quantity: 1,
        order_type: 'MARKET',
      },
    };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await placeSellOrder(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Please place a limit order for ABC because it is in the Trade-to-Trade category.' });
    expect(mockZerodhaService.placeSellOrder).not.toHaveBeenCalled();
  });

  it('prefers a fresh broker-backed price over a stale cached LTP', async () => {
    const mockGetLivePrice = jest.fn().mockReturnValue(7777);
    const mockFetchFreshLivePrice = jest.fn().mockResolvedValue(6312);

    const angelLiveServiceModule = await import('../services/angelLiveService.js');
    angelLiveServiceModule.getLivePrice.mockImplementation(mockGetLivePrice);
    angelLiveServiceModule.fetchFreshLivePrice.mockImplementation(mockFetchFreshLivePrice);

    const req = {
      params: { symbol: 'MTARTECH-EQ' },
      query: {},
    };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getLivePrice(req, res);

    expect(mockFetchFreshLivePrice).toHaveBeenCalledWith('MTARTECH-EQ', { exchange: undefined, stockName: 'MTARTECH-EQ' });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, ltp: 6312 }));
  });
});

describe('getStockInsight', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchAllRows.mockResolvedValue({ data: [], error: null });
  });

  it('applies date and multi-value filters and returns filter options with transactions', async () => {
    const options = [
      { account_type: 'regular', account_name: 'PDM', equity_type: 'stock', broker_name: 'Zerodha' },
      { account_type: 'Regular', account_name: 'PDM', equity_type: 'stock', broker_name: 'Zerodha' },
    ];
    const transactions = [
      { id: 5, stock_name: 'ABC', account_type: 'regular', buy_date: '2024-01-15' },
      { id: 6, stock_name: 'DEF', account_type: 'Regular', buy_date: '2024-01-16' },
    ];
    mockFetchAllRows
      .mockResolvedValueOnce({ data: options, error: null })
      .mockResolvedValueOnce({ data: transactions, error: null })
      .mockResolvedValueOnce({
        data: [{ stock_name: 'ABC', cmp: 125 }, { stock_name: 'DEF', cmp: 126 }],
        error: null,
      });

    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getStockInsight({
      query: {
        from_date: '2024-01-01',
        to_date: '2024-01-31',
        account_type: 'regular',
        account_name: 'PDM',
      },
    }, response);

    expect(mockFetchAllRows).toHaveBeenCalledTimes(3);
    expect(response.json).toHaveBeenCalledWith({
      options: {
        account_type: ['Regular'],
        account_name: ['PDM'],
        equity_type: ['stock'],
        broker_name: ['Zerodha'],
      },
      transactions: [
        { ...transactions[0], cmp: 125 },
        { ...transactions[1], cmp: 126 },
      ],
    });

    const filters = mockFetchAllRows.mock.calls[1][2].filters;
    const query = {
      gte: jest.fn().mockReturnThis(),
      lte: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
    };
    filters.forEach((applyFilter) => applyFilter(query));
    expect(query.gte).toHaveBeenCalledWith('buy_date', '2024-01-01');
    expect(query.lte).toHaveBeenCalledWith('buy_date', '2024-01-31');
    expect(query.in).toHaveBeenCalledWith('account_name', ['PDM']);
    expect(query.in).not.toHaveBeenCalledWith('account_type', expect.anything());
  });

  it('rejects a from date later than the to date', async () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getStockInsight({
      query: { from_date: '2024-02-01', to_date: '2024-01-31' },
    }, response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'From date must be on or before to date.' });
    expect(mockFetchAllRows).not.toHaveBeenCalled();
  });

  it('applies closed-view date filters to sell_date', async () => {
    mockFetchAllRows
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getStockInsight({
      query: {
        date_field: 'sell_date',
        from_date: '2024-01-01',
        to_date: '2024-01-31',
      },
    }, response);

    const filters = mockFetchAllRows.mock.calls[1][2].filters;
    const query = {
      gte: jest.fn().mockReturnThis(),
      lte: jest.fn().mockReturnThis(),
    };
    filters.forEach((applyFilter) => applyFilter(query));
    expect(query.gte).toHaveBeenCalledWith('sell_date', '2024-01-01');
    expect(query.lte).toHaveBeenCalledWith('sell_date', '2024-01-31');
    expect(response.json).toHaveBeenCalledWith({
      options: { account_type: [], account_name: [], equity_type: [], broker_name: [] },
      transactions: [],
    });
  });
});

describe('stock insight transaction mutations', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('updates validated transaction fields by id', async () => {
    const updateQuery = {
      eq: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: { id: 123 }, error: null }),
    };
    const update = jest.fn().mockReturnValue(updateQuery);
    mockSupabase.from.mockReturnValue({ update });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await updateStockInsightTransaction({
      params: { id: '123' },
      body: { quantity: '10', sell_date: '', sell_price: '' },
    }, response);

    expect(mockSupabase.from).toHaveBeenCalledWith('stock_transactions');
    expect(update).toHaveBeenCalledWith({ quantity: 10, sell_date: null, sell_price: null });
    expect(updateQuery.eq).toHaveBeenCalledWith('id', '123');
    expect(response.json).toHaveBeenCalledWith({ transaction: { id: 123 } });
  });

  it('rejects invalid transaction values without updating the database', async () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await updateStockInsightTransaction({
      params: { id: '123' },
      body: { quantity: '-2' },
    }, response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      error: 'quantity must be a valid positive number.',
    });
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it('deletes a transaction by id', async () => {
    const deleteQuery = {
      eq: jest.fn().mockReturnThis(),
      select: jest.fn().mockResolvedValue({ data: [{ id: 123 }], error: null }),
    };
    const remove = jest.fn().mockReturnValue(deleteQuery);
    mockSupabase.from.mockReturnValue({ delete: remove });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await deleteStockInsightTransaction({ params: { id: '123' } }, response);

    expect(mockSupabase.from).toHaveBeenCalledWith('stock_transactions');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(deleteQuery.eq).toHaveBeenCalledWith('id', '123');
    expect(response.json).toHaveBeenCalledWith({ success: true, id: '123' });
  });
});
