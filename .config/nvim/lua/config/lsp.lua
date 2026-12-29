local nmap = require('saltor').nmap

vim.diagnostic.config {
  virtual_text = true,
  virtual_lines = false,
}

-- Spell check
vim.lsp.config('harper_ls', {
  filetypes = { 'jjdescription', 'gitcommit' },
  settings = {
    ['harper-ls'] = {
      enabled = false,
      dialect = 'American',
      linters = {
        SpellCheck = true,
        SpelledNumbers = false,
        AnA = true,
        SentenceCapitalization = true,
        UnclosedQuotes = true,
        WrongQuotes = false,
        LongSentences = true,
        RepeatedWords = true,
        Spaces = true,
        Matcher = true,
        CorrectNumberSuffix = true,
      },
      codeActions = {
        ForceStable = true,
      },
      markdown = {
        IgnoreLinkTitle = false,
      },
      diagnosticSeverity = 'hint',
      isolateEnglish = true,
      maxFileLength = 120000,
      ignoredLintsPath = {},
    },
  },
})

vim.api.nvim_create_autocmd('LspAttach', {
  callback = function(event)
    local telescopeBuiltin = require 'telescope.builtin'

    nmap('gd', vim.lsp.buf.definition, 'LSP: [G]oto [D]efinition')
    nmap('gy', vim.lsp.buf.type_definition, 'LSP: [G]oto t[y]pe definition')
    nmap('grn', vim.lsp.buf.rename, 'LSP: [R]e[n]ame')
    nmap('gra', vim.lsp.buf.code_action, 'LSP: [C]ode [A]ction')
    nmap('grr', telescopeBuiltin.lsp_references, 'LSP: [G]oto [R]eferences')
    nmap('gri', vim.lsp.buf.implementation, 'LSP: [G]oto [I]mplementation')
    nmap('g0', vim.lsp.buf.document_symbol, 'LSP: Document Symbol')

    nmap('<leader>D', vim.lsp.buf.type_definition, 'LSP: Type [D]efinition')
    nmap('<leader>ws', telescopeBuiltin.lsp_dynamic_workspace_symbols, 'LSP: [W]orkspace [S]ymbols')
    -- nmap('<leader>,', telescopeBuiltin.git_files, 'File finder')
    -- nmap('<leader>/', telescopeBuiltin.buffers, 'Buffers')

    -- See `:help K` for why this keymap
    nmap('K', vim.lsp.buf.hover, 'LSP: Hover Documentation')

    -- Lesser used LSP functionality
    nmap('gD', vim.lsp.buf.declaration, 'LSP: [G]oto [D]eclaration')

    -- Create a command `:Format` local to the LSP buffer
    vim.api.nvim_buf_create_user_command(event.buf, 'Format', function(_)
      vim.lsp.buf.format()
    end, { desc = 'Format current buffer with LSP' })
    nmap('<leader>ff', ':Format<CR>', 'Format buffer')
  end,
})

-- TypeScript: projects that install @effect/tsgo get TypeScript 7 (tsgo) with the
-- Effect language service; every other project keeps ts_ls.
local function effect_tsgo_bin(bufnr)
  local root = vim.fs.root(bufnr, 'node_modules')
  local bin = root and root .. '/node_modules/.bin/effect-tsgo'
  if bin and vim.fn.executable(bin) == 1 then
    return root, bin
  end
end

local ts_ls_root_dir = vim.lsp.config.ts_ls.root_dir
vim.lsp.config('ts_ls', {
  root_dir = function(bufnr, on_dir)
    if effect_tsgo_bin(bufnr) then
      return
    end
    ts_ls_root_dir(bufnr, on_dir)
  end,
})

vim.lsp.config('tsgo', {
  cmd = function(dispatchers, config)
    local bin = config.root_dir .. '/node_modules/.bin/effect-tsgo'
    return vim.lsp.rpc.start({ bin, 'tsc', '--lsp', '--stdio' }, dispatchers, { cwd = config.root_dir })
  end,
  root_dir = function(bufnr, on_dir)
    local root = effect_tsgo_bin(bufnr)
    if root then
      on_dir(root)
    end
  end,
  on_attach = function(client, bufnr)
    vim.api.nvim_create_autocmd('BufWritePre', {
      group = vim.api.nvim_create_augroup('TsgoFormatOnSave' .. bufnr, { clear = true }),
      buffer = bufnr,
      callback = function()
        -- projects with dprint or oxfmt are formatted by formatter.nvim instead
        if vim.fs.root(bufnr, { 'dprint.json', 'dprint.jsonc', '.oxfmtrc.json', '.oxfmtrc.jsonc' }) then
          return
        end
        vim.lsp.buf.format { bufnr = bufnr, id = client.id, timeout_ms = 3000 }
      end,
    })
  end,
})
vim.lsp.enable 'tsgo'

vim.lsp.config('tailwindcss', {
  settings = {
    tailwindcss = {
      tailwindCSS = {
        classFunctions = { 'cva', 'tv', 'cn' },
        experimental = {
          classRegex = {
            -- { '(["\'`][^"\'`]*.*?["\'`])', '["\'`]([^"\'`]*).*?["\'`]' }, -- e.g., all strings
            -- { 'cn\\(([^)]*)\\)', '["\'`]([^"\'`]+)["\'`]' }, -- e.g., cn("...")
            -- { 'tv\\(([^)]*)\\)', '["\'`]([^"\'`]*).*?["\'`]' }, -- e.g., tv("...")
            { 'Styles \\=([^;]*);', "'([^']*)'" }, -- e.g. const nameStyles = '...'
            { 'Styles \\=([^;]*);', '"([^"]*)"' }, -- e.g. const nameStyles = "..."
            { 'Styles \\=([^;]*);', '\\`([^\\`]*)\\`' }, -- e.g. const nameStyles = `...`
            -- { 'lassName\\=([^;]*);', '"([^"]*)"' }, -- e.g., <MyDiv nameClassName="..." />
          },
        },
      },
    },
  },
})
