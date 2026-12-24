if !exists('*prop_add_list') || !has('job') || !has('timers')
  finish
endif

let s:helper = expand('<sfile>:p:h:h') . '/support/highlight.py'
let s:groups = {
      \ 'comment': 'Comment', 'comment documentation': 'Comment',
      \ 'function': 'Function', 'keyword': 'Keyword', 'number': 'Number',
      \ 'operator': 'Operator', 'property': 'Identifier', 'punctuation': 'Delimiter',
      \ 'string': 'String', 'string escape': 'SpecialChar',
      \ 'type': 'Type', 'variable parameter': 'Identifier',
      \ }
let s:types = map(uniq(sort(values(s:groups))), {_, group -> 'LaminarTS' . group})
let s:colors = {
      \ 'Comment': 'DarkCyan', 'Delimiter': 'DarkCyan', 'Function': 'DarkBlue',
      \ 'Identifier': 'DarkBlue', 'Keyword': 'DarkMagenta', 'Number': 'DarkRed',
      \ 'Operator': 'DarkMagenta', 'SpecialChar': 'DarkRed', 'String': 'DarkGreen',
      \ 'Type': 'DarkGreen',
      \ }

function! s:Colors() abort
  for [group, color] in items(s:colors)
    let type = 'LaminarTS' . group
    if hlexists(group) && synIDattr(synIDtrans(hlID(group)), 'fg') !=# ''
      execute 'highlight default link' type group
    else
      execute 'highlight default' type 'ctermfg=' . color 'guifg=' . color
    endif
    if empty(prop_type_get(type))
      call prop_type_add(type, {'highlight': type})
    endif
  endfor
endfunction

call s:Colors()

function! s:Apply(buf, tick, channel, message) abort
  if !bufloaded(a:buf) || getbufvar(a:buf, '&filetype') !=# 'laminar'
        \ || getbufvar(a:buf, 'changedtick') != a:tick
    return
  endif
  let positions = {}
  for [capture, range] in json_decode(a:message)
    let group = get(s:groups, capture, '')
    if group !=# ''
      let type = 'LaminarTS' . group
      if !has_key(positions, type)
        let positions[type] = []
      endif
      call add(positions[type], range)
    endif
  endfor
  call prop_remove({'bufnr': a:buf, 'types': s:types, 'all': 1})
  for [type, ranges] in items(positions)
    call prop_add_list({'bufnr': a:buf, 'type': type}, ranges)
  endfor
  redraw
endfunction

function! s:Report(channel, message) abort
  echomsg 'Laminar Tree-sitter: ' . a:message
endfunction

function! s:Highlight(buf, timer) abort
  if bufloaded(a:buf) && getbufvar(a:buf, '&filetype') ==# 'laminar'
    let tick = getbufvar(a:buf, 'changedtick')
    call job_start(['python3', '-I', s:helper], {
          \ 'in_io': 'buffer', 'in_buf': a:buf, 'out_mode': 'nl',
          \ 'out_cb': function('s:Apply', [a:buf, tick]),
          \ 'err_cb': function('s:Report'),
          \ })
  endif
endfunction

function! s:Schedule(buf, delay) abort
  call timer_stop(getbufvar(a:buf, 'laminar_highlight_timer', -1))
  call setbufvar(a:buf, 'laminar_highlight_timer',
        \ timer_start(a:delay, function('s:Highlight', [a:buf])))
endfunction

function! s:FileType(buf) abort
  if getbufvar(a:buf, '&filetype') ==# 'laminar'
    call s:Schedule(a:buf, 0)
  elseif bufloaded(a:buf) && getbufvar(a:buf, 'laminar_highlight_timer', -1) != -1
    call prop_remove({'bufnr': a:buf, 'types': s:types, 'all': 1})
  endif
endfunction

augroup LaminarTreeSitter
  autocmd!
  autocmd BufRead,BufNewFile *.lm setfiletype laminar
  autocmd ColorScheme * call s:Colors()
  autocmd FileType * call s:FileType(str2nr(expand('<abuf>')))
  autocmd TextChanged,TextChangedI,TextChangedP * if &filetype ==# 'laminar'
        \ | call s:Schedule(bufnr(), 120) | endif
augroup END
