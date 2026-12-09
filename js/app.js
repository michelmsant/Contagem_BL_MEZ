(function() {
    'use strict';
    
    const currentUser = Auth.checkAccess();
    if (!currentUser) return;
    const isMaster = Auth.isMaster();
    
    const $ = (s) => document.querySelector(s);
    const $$ = (s) => document.querySelectorAll(s);
    
    const ULTIMA_RUA_KEY = 'blmez_ultima_rua';
    
    // Elementos
    const userNameDisplay = $('#userNameDisplay');
    const masterBadge = $('#masterBadge');
    const connectionDot = $('#connectionDot');
    const inputRua = $('#rua');
    const inputCodigo = $('#codigo');
    const inputDescricao = $('#descricao');
    const inputEmbalagem = $('#embalagem');
    const inputQuantidade = $('#quantidade');
    const inputObservacoes = $('#observacoes');
    
    const state = {
        produtosMapCodAcesso: new Map(),
        produtosMapSeqProduto: new Map(),
        baseMeta: null,
        contagensLocal: [],
        contagensFinalizadas: [],
        resolvendoDuplicidade: null,
        salvandoContagem: false,
        dbConnected: false
    };
    
    // ============ INICIALIZAÇÃO ============
    async function init() {
        try {
            if (userNameDisplay) userNameDisplay.textContent = '👤 ' + (currentUser.nome || currentUser.usuario);
            
            if (isMaster) {
                if (masterBadge) masterBadge.style.display = 'inline';
                if ($('#menuBase')) $('#menuBase').style.display = 'block';
                if ($('#menuHistorico')) $('#menuHistorico').style.display = 'block';
                if ($('#menuUsuarios')) $('#menuUsuarios').style.display = 'block';
            }
            
            loadContagens();
            
            const meta = Database.loadBaseMeta();
            if (meta && !state.baseMeta) state.baseMeta = meta;
            
            const ultimaRua = localStorage.getItem(ULTIMA_RUA_KEY);
            if (ultimaRua && inputRua) inputRua.value = ultimaRua;
            
            if (localStorage.getItem('blmez_darkmode') === '1') {
                document.body.classList.add('dark-mode');
                const darkBtn = $('#menuDarkMode');
                if (darkBtn) darkBtn.textContent = '☀️ Modo Claro';
            }
            
            atualizarHistoricoRua();
            renderizarHistorico();
            renderizarDashboard();
            atualizarEstatisticas();
            atualizarInfoImportacao();
            
            setupEventListeners();
            
        } catch (err) {
            console.error('❌ Erro na inicialização:', err);
        }
        
        // Banco de dados em segundo plano
        try {
            const dbOk = Database.init();
            state.dbConnected = dbOk;
            if (connectionDot) connectionDot.textContent = dbOk ? '🟢' : '🔴';
            
            if (dbOk) {
                const testOk = await Database.testConnection();
                state.dbConnected = testOk;
                if (connectionDot) connectionDot.textContent = testOk ? '🟢' : '🔴';
                
                if (testOk) {
                    await carregarBaseDoSupabase();
                    await syncFromSupabase();
                    atualizarHistoricoRua();
                    renderizarHistorico();
                    renderizarDashboard();
                    atualizarEstatisticas();
                }
            }
        } catch(e) { console.error(e); }
    }
    
    async function syncFromSupabase() {
        if (!Database.supabase) return;
        try {
            const remotas = await Database.fetchContagens();
            if (remotas && remotas.length > 0) {
                state.contagensFinalizadas = remotas.map(c => ({
                    localId: 'remote_' + c.id, supabase_id: c.id, data: c.data, rua: c.rua, codigo: c.codigo, descricao: c.descricao, embalagem: c.embalagem, quantidade: c.quantidade, contagem: c.contagem || 1, observacoes: c.observacoes || '', usuario: c.matricula || '', usuarioNome: c.usuario || '', dataISO: c.created_at, finalizada: true, synced: true
                }));
            }
        } catch (err) { console.error(err); }
    }
    
    // ============ BASE DE PRODUTOS ============
    async function carregarBaseDoSupabase() {
        if (!Database.supabase) return;
        try {
            const produtos = await Database.fetchProdutos();
            if (produtos && produtos.length > 0) {
                construirIndices(produtos);
                state.baseMeta = { nomeArquivo: 'Supabase', totalRegistros: produtos.length, dataHoraImportacao: new Date().toISOString() };
                Database.saveBaseMeta(state.baseMeta);
                atualizarInfoImportacao(); atualizarBaseInfo();
            }
        } catch (err) { console.error(err); }
    }
    
    function construirIndices(produtos) {
        state.produtosMapCodAcesso.clear(); state.produtosMapSeqProduto.clear();
        for (const p of produtos) {
            const emb = p.embalagem && p.qtdembalagem ? p.embalagem + ' x ' + p.qtdembalagem : (p.embalagem || p.qtdembalagem || '');
            const prod = { seqProduto: p.seqproduto || '', descCompleta: p.desccompleta || '', codAcesso: p.codacesso || '', embalagem: p.embalagem || '', qtdEmbalagem: p.qtdembalagem || '', embalagemFormatada: emb };
            if (prod.codAcesso) state.produtosMapCodAcesso.set(prod.codAcesso, prod);
            if (prod.seqProduto) state.produtosMapSeqProduto.set(prod.seqProduto, prod);
        }
    }
    
    function atualizarInfoImportacao() {
        const importInfo = $('#importInfo');
        if (!importInfo) return;
        if (!state.baseMeta || state.produtosMapCodAcesso.size === 0) {
            importInfo.innerHTML = '<span style="color:var(--orange);">⚠️ Nenhuma base carregada.</span>';
            return;
        }
        const dh = Utils.formatDataHora(state.baseMeta.dataHoraImportacao);
        importInfo.innerHTML = '<span class="badge">📄 ' + Utils.escapeHTML(state.baseMeta.nomeArquivo || 'Base') + '</span> <span class="badge">📊 ' + state.produtosMapCodAcesso.size.toLocaleString('pt-BR') + ' registros</span> <span>📅 ' + dh.data + ' ' + dh.hora + '</span>';
    }
    
    function atualizarBaseInfo() {
        const baseInfo = $('#baseInfo');
        if (baseInfo) baseInfo.textContent = state.produtosMapCodAcesso.size.toLocaleString('pt-BR') + ' produtos na base';
    }
    
    // ============ IMPORTAÇÃO DE BASE (TXT E EXCEL) ============
    function parseArquivoTXT(texto) {
        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const produtos = [];
        let ignoradas = 0;
        
        for (const linha of linhas) {
            const trimmed = linha.trim();
            if (!trimmed) continue;
            
            const partes = trimmed.split(';');
            if (partes.length < 5) { ignoradas++; continue; }
            
            const seqproduto = partes[0].trim();
            const desccompleta = partes[1].trim();
            const codacesso = partes[2].trim();
            const embalagem = partes[3].trim();
            const qtdembalagem = partes[4].trim();
            
            if (!seqproduto || !codacesso) { ignoradas++; continue; }
            
            produtos.push({
                seqproduto, desccompleta, codacesso, embalagem,
                qtdembalagem: parseInt(qtdembalagem) || 0
            });
        }
        return { produtos, ignoradas };
    }

    async function processarImportacaoBase(file) {
        const importStatus = $('#importStatusMaster');
        const progressBar = $('#progressBarMaster');
        const progressFill = $('#progressFillMaster');
        
        if (!file) return;
        
        const isExcel = file.name.endsWith('.xlsx') || file.name.endsWith('.xls');
        
        if (importStatus) importStatus.textContent = '📖 Lendo arquivo...';
        if (progressBar) progressBar.classList.add('active');
        if (progressFill) progressFill.style.width = '0%';
        
        try {
            let produtos = [];
            let ignoradas = 0;

            if (isExcel) {
                if (typeof XLSX === 'undefined') {
                    throw new Error('Biblioteca Excel não carregada.');
                }
                
                const arrayBuffer = await file.arrayBuffer();
                const workbook = XLSX.read(arrayBuffer, { type: 'array' });
                const primeiraAba = workbook.SheetNames[0];
                const worksheet = workbook.Sheets[primeiraAba];
                const dadosJson = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
                
                let linhaCabecalhoIndex = 0;
                for (let i = 0; i < dadosJson.length; i++) {
                    if (dadosJson[i].length > 0 && dadosJson[i][0] !== undefined && dadosJson[i][0] !== '') {
                        linhaCabecalhoIndex = i;
                        break;
                    }
                }

                const cabecalhos = dadosJson[linhaCabecalhoIndex].map(c => String(c).trim().toLowerCase());
                
                const idxSeq = cabecalhos.findIndex(c => c.includes('seqproduto') || c.includes('sequencial'));
                const idxDesc = cabecalhos.findIndex(c => c.includes('desccompleta') || c.includes('descrição') || c.includes('descricao'));
                const idxCod = cabecalhos.findIndex(c => c.includes('codacesso') || c.includes('código') || c.includes('codigo'));
                const idxEmb = cabecalhos.findIndex(c => c.includes('embalagem'));
                const idxQtd = cabecalhos.findIndex(c => c.includes('qtdembalagem') || c.includes('quantidade'));

                const colSeq = idxSeq >= 0 ? idxSeq : 0;
                const colDesc = idxDesc >= 0 ? idxDesc : 1;
                const colCod = idxCod >= 0 ? idxCod : 2;
                const colEmb = idxEmb >= 0 ? idxEmb : 3;
                const colQtd = idxQtd >= 0 ? idxQtd : 4;

                for (let i = linhaCabecalhoIndex + 1; i < dadosJson.length; i++) {
                    const linha = dadosJson[i];
                    if (!linha || linha.length === 0) continue;

                    const seq = String(linha[colSeq] || '').trim();
                    const desc = String(linha[colDesc] || '').trim();
                    const cod = String(linha[colCod] || '').trim();
                    const emb = String(linha[colEmb] || '').trim();
                    const qtd = parseInt(linha[colQtd]) || 0;

                    if (!seq || !cod) { ignoradas++; continue; }

                    produtos.push({
                        seqproduto: seq, desccompleta: desc, codacesso: cod, embalagem: emb, qtdembalagem: qtd
                    });
                }

            } else {
                const texto = await file.text();
                const resultado = parseArquivoTXT(texto);
                produtos = resultado.produtos;
                ignoradas = resultado.ignoradas;
            }
            
            if (importStatus) importStatus.textContent = '🔍 Processando dados...';
            
            if (produtos.length === 0) {
                if (importStatus) importStatus.innerHTML = '<span style="color:var(--red);">❌ Nenhum produto válido encontrado no arquivo.</span>';
                if (progressBar) progressBar.classList.remove('active');
                Utils.showToast('❌ Arquivo inválido ou vazio', 'error');
                return;
            }
            
            const amostra = produtos.slice(0, 3).map(p => `• ${p.seqproduto} | ${p.desccompleta.substring(0, 30)}... | ${p.codacesso}`).join('\n');
            const msg = `📦 Encontrados ${produtos.length.toLocaleString('pt-BR')} produtos válidos.` +
                        (ignoradas > 0 ? `\n⚠️ ${ignoradas} linha(s) ignorada(s) por formato inválido.` : '') +
                        `\n\nPrimeiros registros:\n${amostra}` +
                        `\n\nDeseja substituir a base atual no Supabase?`;
            
            if (!confirm(msg)) {
                if (importStatus) importStatus.textContent = '❌ Importação cancelada.';
                if (progressBar) progressBar.classList.remove('active');
                return;
            }
            
            if (!Database.supabase) {
                if (importStatus) importStatus.innerHTML = '<span style="color:var(--red);">❌ Supabase não conectado. Não é possível importar.</span>';
                if (progressBar) progressBar.classList.remove('active');
                Utils.showToast('❌ Sem conexão com o banco', 'error');
                return;
            }
            
            if (importStatus) importStatus.textContent = '📤 Enviando para o Supabase...';
            
            await Database.replaceProdutos(produtos, (pct) => {
                if (progressFill) progressFill.style.width = pct + '%';
                if (importStatus) importStatus.textContent = `📤 Enviando... ${pct}%`;
            });
            
            if (progressFill) progressFill.style.width = '100%';
            
            state.baseMeta = {
                nomeArquivo: file.name,
                totalRegistros: produtos.length,
                dataHoraImportacao: new Date().toISOString()
            };
            Database.saveBaseMeta(state.baseMeta);
            
            await carregarBaseDoSupabase();
            atualizarInfoImportacao();
            atualizarBaseInfo();
            
            if (importStatus) {
                importStatus.innerHTML = `<span style="color:var(--green);">✅ Base importada com sucesso! ${produtos.length.toLocaleString('pt-BR')} produtos.</span>`;
            }
            Utils.showToast('✅ Base importada!', 'success');
            
            const fileInput = $('#fileInputMaster');
            if (fileInput) fileInput.value = '';
            
            setTimeout(() => {
                if (progressBar) progressBar.classList.remove('active');
                if (progressFill) progressFill.style.width = '0%';
            }, 2000);
            
        } catch (err) {
            console.error('Erro na importação:', err);
            if (importStatus) importStatus.innerHTML = `<span style="color:var(--red);">❌ Erro: ${Utils.escapeHTML(err.message)}</span>`;
            if (progressBar) progressBar.classList.remove('active');
            Utils.showToast('❌ Erro na importação', 'error');
        }
    }
    
    // ============ PESQUISA E ITEM MANUAL ============
    function pesquisarProduto(codigo) {
        if (!codigo?.trim()) return null;
        const c = codigo.trim();
        if (state.produtosMapCodAcesso.has(c)) return state.produtosMapCodAcesso.get(c);
        if (state.produtosMapSeqProduto.has(c)) return state.produtosMapSeqProduto.get(c);
        for (const [k, v] of state.produtosMapCodAcesso) if (k.startsWith(c)) return v;
        return null;
    }
    
    function processarCodigo(codigoDigitado) {
        const avisoNaoEncontrado = $('#avisoNaoEncontrado');

        if (!codigoDigitado?.trim()) { 
            if (inputDescricao) { inputDescricao.value = ''; inputDescricao.readOnly = true; inputDescricao.classList.remove('input-warning'); }
            if (inputEmbalagem) inputEmbalagem.value = ''; 
            if (avisoNaoEncontrado) avisoNaoEncontrado.style.display = 'none';
            return; 
        }
        
        if (!state.produtosMapCodAcesso.size) { 
            Utils.showToast('⚠️ Base vazia', 'error'); 
            return; 
        }
        
        const produto = pesquisarProduto(codigoDigitado);
        
        if (produto) {
            if (inputDescricao) {
                inputDescricao.value = produto.descCompleta;
                inputDescricao.readOnly = true;
                inputDescricao.classList.remove('input-warning');
            }
            if (inputEmbalagem) inputEmbalagem.value = produto.embalagemFormatada;
            if (inputCodigo) { 
                inputCodigo.value = produto.seqProduto || codigoDigitado; 
                inputCodigo.classList.add('input-success'); 
                setTimeout(() => inputCodigo?.classList.remove('input-success'), 1500); 
            }
            if (avisoNaoEncontrado) avisoNaoEncontrado.style.display = 'none';
            Utils.playBeep(); Utils.vibrate(40);
        } else {
            // ITEM NÃO ENCONTRADO: Liberar preenchimento manual
            if (inputDescricao) {
                inputDescricao.value = '';
                inputDescricao.readOnly = false;
                inputDescricao.classList.add('input-warning');
                setTimeout(() => inputDescricao?.focus(), 100);
            }
            if (inputEmbalagem) inputEmbalagem.value = '';
            if (inputCodigo) { 
                inputCodigo.classList.add('input-error'); 
                setTimeout(() => inputCodigo?.classList.remove('input-error'), 1500); 
            }
            if (avisoNaoEncontrado) avisoNaoEncontrado.style.display = 'block';
            Utils.showToast('⚠️ Item não cadastrado. Digite a descrição.', 'warning');
        }
    }
    
    // ============ CONTAGENS ============
    function loadContagens() {
        try { state.contagensLocal = JSON.parse(localStorage.getItem(Database.KEYS.CONTAGENS) || '[]'); } catch (e) { state.contagensLocal = []; }
    }
    
    function saveContagens() {
        try { localStorage.setItem(Database.KEYS.CONTAGENS, JSON.stringify(state.contagensLocal)); } catch (e) {}
    }
    
    function salvarContagem(contagem) {
        delete contagem.faixa;
        const ruaFinalizada = state.contagensFinalizadas.find(c => c.rua === contagem.rua && c.contagem === 1);
        const numeroContagemAtual = ruaFinalizada ? 2 : 1;
        contagem.contagem = numeroContagemAtual;
        contagem.finalizada = false; contagem.synced = false; contagem.supabase_id = null;
        
        const idx = state.contagensLocal.findIndex(c => c.rua === contagem.rua && c.codigo === contagem.codigo && c.contagem === numeroContagemAtual && c.finalizada === false);
        
        if (idx >= 0) {
            return new Promise(resolve => {
                state.resolvendoDuplicidade = (op) => {
                    state.resolvendoDuplicidade = null;
                    if (op === 'editar') {
                        state.contagensLocal[idx] = { ...contagem, synced: false, localId: state.contagensLocal[idx].localId, contagem: numeroContagemAtual, finalizada: false };
                    } else if (op === 'somar') {
                        state.contagensLocal[idx].quantidade += contagem.quantidade;
                        state.contagensLocal[idx].observacoes = contagem.observacoes || state.contagensLocal[idx].observacoes || '';
                        state.contagensLocal[idx].data = contagem.data; state.contagensLocal[idx].hora = contagem.hora; state.contagensLocal[idx].dataISO = contagem.dataISO;
                        state.contagensLocal[idx].usuario = contagem.usuario; state.contagensLocal[idx].usuarioNome = contagem.usuarioNome;
                        state.contagensLocal[idx].contagem = numeroContagemAtual;
                    } else { resolve(op); return; }
                    saveContagens(); atualizarHistoricoRua(); resolve(op);
                };
                const msgDup = $('#msgDuplicidade');
                const modDup = $('#modalDuplicidade');
                if(msgDup) msgDup.innerHTML = '<strong>' + Utils.escapeHTML(state.contagensLocal[idx].rua) + '</strong><br>Código: ' + Utils.escapeHTML(state.contagensLocal[idx].codigo) + '<br>Contagem: ' + numeroContagemAtual + 'ª<br>Qtd atual: ' + state.contagensLocal[idx].quantidade + ' | Somar: ' + contagem.quantidade;
                if(modDup) modDup.style.display = 'flex';
            });
        }
        state.contagensLocal.push(contagem); saveContagens(); atualizarHistoricoRua(); 
        return Promise.resolve('novo');
    }
    
    // ============ HISTÓRICO DA RUA ============
    function atualizarHistoricoRua() {
        const ruaSelecionada = inputRua?.value || '';
        const cardHistoricoRua = $('#cardHistoricoRua');
        const ruaAtualHistorico = $('#ruaAtualHistorico');
        const indicadorContagem = $('#indicadorContagem');
        const tabelaHistoricoRua = $('#tabelaHistoricoRua');
        const nenhumHistoricoRua = $('#nenhumHistoricoRua');
        const btnFinalizarRua = $('#btnFinalizarRua');
        
        if (!ruaSelecionada) { if (cardHistoricoRua) cardHistoricoRua.style.display = 'none'; return; }
        if (cardHistoricoRua) cardHistoricoRua.style.display = 'block';
        if (ruaAtualHistorico) ruaAtualHistorico.textContent = ruaSelecionada;
        
        const contagensPendentes = state.contagensLocal.filter(c => c.rua === ruaSelecionada && c.finalizada === false);
        const ruaFinalizada = state.contagensFinalizadas.find(c => c.rua === ruaSelecionada && c.contagem === 1);
        
        if (indicadorContagem) {
            if (ruaFinalizada) { indicadorContagem.textContent = '🔄 SEGUNDA contagem da rua ' + ruaSelecionada; indicadorContagem.style.background = 'var(--orange-light)'; indicadorContagem.style.color = 'var(--orange-dark)'; }
            else if (contagensPendentes.length > 0) { indicadorContagem.textContent = '📝 PRIMEIRA contagem em andamento na rua ' + ruaSelecionada; indicadorContagem.style.background = 'var(--green-light)'; indicadorContagem.style.color = 'var(--green-dark)'; }
            else { indicadorContagem.textContent = '📝 Aguardando itens para contagem da rua ' + ruaSelecionada; indicadorContagem.style.background = 'var(--accent-light)'; indicadorContagem.style.color = 'var(--accent)'; }
        }
        
        if (tabelaHistoricoRua) {
            tabelaHistoricoRua.innerHTML = '';
            if (contagensPendentes.length === 0) { if (nenhumHistoricoRua) { nenhumHistoricoRua.textContent = 'Nenhuma contagem pendente para esta rua.'; nenhumHistoricoRua.style.display = 'block'; } }
            else {
                if (nenhumHistoricoRua) nenhumHistoricoRua.style.display = 'none';
                contagensPendentes.forEach(c => {
                    const tr = document.createElement('tr');
                    tr.innerHTML = '<td>' + Utils.escapeHTML(c.rua) + '</td><td>' + Utils.escapeHTML(c.codigo) + '</td><td>' + Utils.escapeHTML(c.descricao) + '</td><td><strong>' + c.quantidade + '</strong></td>';
                    tabelaHistoricoRua.appendChild(tr);
                });
            }
        }
        if (btnFinalizarRua) btnFinalizarRua.style.display = contagensPendentes.length === 0 ? 'none' : 'block';
    }
    
    // ============ FINALIZAR ============
    async function finalizarContagemRua() {
        const ruaSelecionada = inputRua?.value || '';
        if (!ruaSelecionada) { Utils.showToast('⚠️ Selecione uma rua', 'error'); return; }
        const ruaFinalizada = state.contagensFinalizadas.find(c => c.rua === ruaSelecionada && c.contagem === 1);
        const numeroContagem = ruaFinalizada ? 2 : 1;
        const contagensParaFinalizar = state.contagensLocal.filter(c => c.rua === ruaSelecionada && c.contagem === numeroContagem && c.finalizada === false);
        
        if (contagensParaFinalizar.length === 0) { Utils.showToast('⚠️ Nada para finalizar', 'error'); return; }
        if (!confirm('Finalizar ' + numeroContagem + 'ª contagem da rua ' + ruaSelecionada + '?\nTotal: ' + contagensParaFinalizar.length + ' itens')) return;
        
        try {
            if (Database.supabase && navigator.onLine) {
                for (const c of contagensParaFinalizar) {
                    try {
                        const res = await Database.saveContagem({ data: c.data, rua: c.rua, codigo: c.codigo, descricao: c.descricao, embalagem: c.embalagem, quantidade: c.quantidade, contagem: numeroContagem, observacoes: c.observacoes || '', matricula: c.usuario || '', usuario: c.usuarioNome || '' });
                        c.supabase_id = res.id; c.synced = true; c.finalizada = true;
                    } catch (err) { throw err; }
                }
                state.contagensFinalizadas = [...state.contagensFinalizadas, ...contagensParaFinalizar];
                state.contagensLocal = state.contagensLocal.filter(c => !(c.rua === ruaSelecionada && c.contagem === numeroContagem && c.finalizada === false));
                saveContagens();
                Utils.showToast('✅ ' + numeroContagem + 'ª contagem da rua ' + ruaSelecionada + ' finalizada!', 'success');
            } else {
                contagensParaFinalizar.forEach(c => { c.finalizada = true; }); saveContagens();
                Utils.showToast('⚠️ Offline - contagem finalizada localmente', 'warning');
            }
            atualizarHistoricoRua(); renderizarHistorico(); renderizarDashboard(); atualizarEstatisticas();
        } catch (err) { Utils.showToast('❌ Erro: ' + err.message, 'error'); }
    }
    
    // ============ RENDER ============
    function getHistoricoFiltrado() {
        const filtroRua = $('#filtroRua');
        const filtroCodigo = $('#filtroCodigo');
        const filtroDescricao = $('#filtroDescricao');
        
        let lista = [...state.contagensFinalizadas];
        if (filtroRua?.value.trim()) lista = lista.filter(c => c.rua.toLowerCase().includes(filtroRua.value.toLowerCase().trim()));
        if (filtroCodigo?.value.trim()) lista = lista.filter(c => c.codigo.toLowerCase().includes(filtroCodigo.value.toLowerCase().trim()));
        if (filtroDescricao?.value.trim()) lista = lista.filter(c => c.descricao.toLowerCase().includes(filtroDescricao.value.toLowerCase().trim()));
        lista.sort((a,b)=>new Date(b.dataISO||0)-new Date(a.dataISO||0));
        return lista;
    }
    
    function renderizarHistorico() {
        const tabelaHistorico = $('#tabelaHistorico');
        const nenhumRegistro = $('#nenhumRegistro');
        if (!tabelaHistorico) return;
        
        const lista = getHistoricoFiltrado(); tabelaHistorico.innerHTML = '';
        if (!lista.length) { if (nenhumRegistro) nenhumRegistro.style.display = 'block'; }
        else { if (nenhumRegistro) nenhumRegistro.style.display = 'none';
            lista.forEach(c => { const tr = document.createElement('tr'); tr.innerHTML = '<td>'+Utils.escapeHTML(c.rua)+'</td><td>'+Utils.escapeHTML(c.codigo)+' ☁️</td><td>'+Utils.escapeHTML(c.descricao)+'</td><td>'+Utils.escapeHTML(c.embalagem)+'</td><td><strong>'+c.quantidade+'</strong></td><td>'+(c.data||'--')+'</td><td>'+(c.hora||'--')+'</td><td>'+Utils.escapeHTML(c.usuarioNome||c.usuario||'--')+'</td><td>'+(c.contagem||1)+'ª</td><td>✅ Finalizada</td><td><button class="btn btn-danger-text btn-sm btn-excluir" data-id="'+c.localId+'">🗑️</button></td>'; tabelaHistorico.appendChild(tr); });
            tabelaHistorico.querySelectorAll('.btn-excluir').forEach(b=>b.addEventListener('click',async function(){const i=state.contagensFinalizadas.findIndex(c=>c.localId===this.dataset.id);if(i>=0){if(confirm('Excluir?')){const c=state.contagensFinalizadas[i];if(c.supabase_id&&Database.supabase)await Database.deleteContagem(c.supabase_id);state.contagensFinalizadas.splice(i,1);renderizarHistorico();renderizarDashboard();atualizarEstatisticas();}}}));
        }
    }
    
    function renderizarDashboard() {
        const tabelaDashboard = $('#tabelaDashboard');
        const nenhumDashboard = $('#nenhumDashboard');
        if (!tabelaDashboard) return;
        
        const ruas = {}; state.contagensFinalizadas.forEach(c=>{if(!ruas[c.rua])ruas[c.rua]={itens:0,paletes:0,ultima:'',contagem:1};ruas[c.rua].itens++;ruas[c.rua].paletes+=c.quantidade;if(!ruas[c.rua].ultima||new Date(c.dataISO)>new Date(ruas[c.rua].ultima))ruas[c.rua].ultima=c.dataISO;if(c.contagem>ruas[c.rua].contagem)ruas[c.rua].contagem=c.contagem;});
        tabelaDashboard.innerHTML = ''; const entradas = Object.entries(ruas);
        if (!entradas.length) { if (nenhumDashboard) nenhumDashboard.style.display = 'block'; }
        else { if (nenhumDashboard) nenhumDashboard.style.display = 'none'; entradas.forEach(([rua,dados])=>{const dh=dados.ultima?Utils.formatDataHora(dados.ultima):{data:'--',hora:'--'};const tr=document.createElement('tr');tr.innerHTML='<td><strong>'+Utils.escapeHTML(rua)+'</strong></td><td>'+dados.itens+'</td><td>'+dados.paletes+'</td><td>'+dh.data+' '+dh.hora+'</td><td>'+dados.contagem+'ª</td><td>✅</td>';tabelaDashboard.appendChild(tr);}); }
    }
    
    function atualizarEstatisticas() {
        const statItens = $('#statItens');
        const statPaletes = $('#statPaletes');
        const statProdutos = $('#statProdutos');
        const statUltima = $('#statUltima');
        
        const totalGeral = state.contagensFinalizadas.length;
        if (statItens) statItens.textContent = totalGeral.toLocaleString('pt-BR');
        if (statPaletes) statPaletes.textContent = state.contagensFinalizadas.reduce((s,c)=>s+(c.quantidade||0),0).toLocaleString('pt-BR');
        if (statProdutos) statProdutos.textContent = new Set(state.contagensFinalizadas.map(c=>c.codigo)).size.toLocaleString('pt-BR');
        if (statUltima && state.contagensFinalizadas.length) { const u=state.contagensFinalizadas[state.contagensFinalizadas.length-1]; statUltima.textContent=(u.data||'--')+' '+(u.hora||'--'); }
    }
    
    // ============ USUÁRIOS ============
    async function renderizarUsuarios() {
        const tabelaUsuarios = $('#tabelaUsuarios');
        const nenhumUsuario = $('#nenhumUsuario');
        if (!tabelaUsuarios) return;
        const users = await Auth.getAllUsers(); tabelaUsuarios.innerHTML = '';
        if (!users.length) { if (nenhumUsuario) nenhumUsuario.style.display = 'block'; }
        else { if (nenhumUsuario) nenhumUsuario.style.display = 'none';
            users.forEach(u=>{const tr=document.createElement('tr');const dc=u.created_at?Utils.formatDataHora(u.created_at):{data:'--',hora:'--'};tr.innerHTML='<td>'+Utils.escapeHTML(u.nome)+'</td><td>'+Utils.escapeHTML(u.usuario)+'</td><td>'+(u.role==='master'?'👑 Master':'👤 Usuário')+'</td><td>'+(u.ativo!==false?'🟢':'🔴')+'</td><td>'+dc.data+'</td><td>'+(u.usuario!=='5461448'?'<button class="btn btn-outline btn-sm btn-toggle-user" data-user="'+u.usuario+'" data-role="'+(u.role==='master'?'user':'master')+'">'+(u.role==='master'?'⬇':'⬆')+'</button> <button class="btn btn-danger-text btn-sm btn-delete-user" data-user="'+u.usuario+'">🗑️</button>':'Admin')+'</td>';tabelaUsuarios.appendChild(tr);});
            tabelaUsuarios.querySelectorAll('.btn-toggle-user').forEach(b=>b.addEventListener('click',async function(){await Auth.updateUser(this.dataset.user,{role:this.dataset.role});renderizarUsuarios();}));
            tabelaUsuarios.querySelectorAll('.btn-delete-user').forEach(b=>b.addEventListener('click',async function(){await Auth.deleteUser(this.dataset.user);renderizarUsuarios();}));
        }
    }
    
    // ============ EVENTOS ============
    function setupEventListeners() {
        const hamburgerBtn = $('#hamburgerBtn');
        const sidebar = $('#sidebar');
        const sidebarOverlay = $('#sidebarOverlay');
        const sidebarClose = $('#sidebarClose');

        if (hamburgerBtn) hamburgerBtn.addEventListener('click', () => { if(sidebar) sidebar.classList.add('open'); if(sidebarOverlay) sidebarOverlay.classList.add('open'); });
        if (sidebarClose) sidebarClose.addEventListener('click', () => { if(sidebar) sidebar.classList.remove('open'); if(sidebarOverlay) sidebarOverlay.classList.remove('open'); });
        if (sidebarOverlay) sidebarOverlay.addEventListener('click', () => { if(sidebar) sidebar.classList.remove('open'); if(sidebarOverlay) sidebarOverlay.classList.remove('open'); });
        
        // SIDEBAR NAVEGAÇÃO
        $$('.sidebar-item[data-section]').forEach(item => item.addEventListener('click', () => {
            const nome = item.dataset.section;
            ['secaoContagem', 'secaoBase', 'secaoHistorico', 'secaoDashboard', 'secaoUsuarios'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.classList.remove('active');
            });
            const mapa = { contagem: 'secaoContagem', base: 'secaoBase', historico: 'secaoHistorico', dashboard: 'secaoDashboard', usuarios: 'secaoUsuarios' };
            const secao = document.getElementById(mapa[nome]);
            if (secao) secao.classList.add('active');
            
            $$('.sidebar-item[data-section]').forEach(i => i.classList.remove('active'));
            item.classList.add('active');
            
            if(nome === 'historico') renderizarHistorico();
            if(nome === 'dashboard') { renderizarDashboard(); atualizarEstatisticas(); }
            if(nome === 'usuarios') renderizarUsuarios();
            if(nome === 'contagem') atualizarHistoricoRua();
            if(sidebar) sidebar.classList.remove('open'); if(sidebarOverlay) sidebarOverlay.classList.remove('open');
        }));
        
        // DARK MODE
        const darkBtn = $('#menuDarkMode');
        if (darkBtn) darkBtn.addEventListener('click', () => { document.body.classList.toggle('dark-mode'); localStorage.setItem('blmez_darkmode', document.body.classList.contains('dark-mode')?'1':'0'); darkBtn.textContent = document.body.classList.contains('dark-mode')?'☀️ Modo Claro':'🌓 Modo Escuro'; });
        
        // SYNC
        const btnSync = $('#menuSync');
        if(btnSync) btnSync.addEventListener('click', async () => { await syncFromSupabase(); Utils.showToast('✅ Sincronizado!','success'); });
        
        // BACKUP
        const btnBackup = $('#menuBackup');
        if (btnBackup) {
            btnBackup.addEventListener('click', () => {
                const dados = [...state.contagensLocal, ...state.contagensFinalizadas];
                if (!dados.length) {
                    Utils.showToast('⚠️ Nenhum dado para backup.', 'error');
                    return;
                }
                const json = JSON.stringify(dados, null, 2);
                const blob = new Blob([json], { type: 'application/json' });
                Utils.downloadBlob(blob, `backup_blmez_${new Date().toISOString().slice(0, 10)}.json`);
                Utils.showToast('✅ Backup realizado com sucesso!', 'success');
            });
        }

        // RESTAURAR
        const btnRestore = $('#menuRestore');
        const restoreFileInput = $('#restoreFileInput');
        
        if (btnRestore && restoreFileInput) {
            btnRestore.addEventListener('click', () => restoreFileInput.click());
            
            restoreFileInput.addEventListener('change', (e) => {
                if (!e.target.files[0]) return;
                const reader = new FileReader();
                reader.onload = (ev) => {
                    try {
                        const dados = JSON.parse(ev.target.result);
                        if (!Array.isArray(dados)) throw new Error('Formato inválido');
                        
                        if (confirm(`Restaurar ${dados.length} registros? Isso substituirá o histórico atual.`)) {
                            state.contagensLocal = dados.filter(c => !c.finalizada);
                            state.contagensFinalizadas = dados.filter(c => c.finalizada);
                            
                            saveContagens();
                            renderizarHistorico();
                            renderizarDashboard();
                            atualizarEstatisticas();
                            atualizarHistoricoRua();
                            
                            Utils.showToast(`✅ ${dados.length} registros restaurados!`, 'success');
                        }
                    } catch (err) {
                        Utils.showToast('❌ Arquivo inválido.', 'error');
                    }
                };
                reader.readAsText(e.target.files[0]);
                e.target.value = '';
            });
        }

        // ============ LIMPAR CACHE ============
        const menuLimparCache = $('#menuLimparCache');
        if (menuLimparCache) {
            menuLimparCache.addEventListener('click', async () => {
                if (!confirm('🧹 ATENÇÃO!\n\nIsso vai limpar o cache do aplicativo e recarregar a página para buscar as versões mais recentes.\n\nSuas contagens salvas NÃO serão apagadas.\n\nDeseja continuar?')) {
                    return;
                }

                try {
                    Utils.showToast('🧹 Limpando cache...', '');
                    
                    // 1. Desregistra Service Workers (se houver algum no futuro)
                    if ('serviceWorker' in navigator) {
                        const registrations = await navigator.serviceWorker.getRegistrations();
                        for (let registration of registrations) {
                            await registration.unregister();
                        }
                    }

                    // 2. Limpa o Cache Storage da API
                    if ('caches' in window) {
                        const cacheNames = await caches.keys();
                        for (let name of cacheNames) {
                            await caches.delete(name);
                        }
                    }

                    // 3. Força o recarregamento ignorando o cache do navegador
                    // O setTimeout dá um pequeno delay para o toast aparecer antes de recarregar
                    setTimeout(() => {
                        window.location.reload(true);
                    }, 500);

                } catch (err) {
                    console.error('Erro ao limpar cache:', err);
                    // Se der erro (raro), recarrega de qualquer forma
                    window.location.reload(true);
                }
            });
        }

        // SAIR
        const btnLogout = $('#menuLogout');
        if (btnLogout) {
            btnLogout.addEventListener('click', () => {
                if (confirm('Deseja realmente sair?')) {
                    Auth.logout();
                }
            });
        }
        
        // EXPORT CSV
        const btnExportCSV = $('#btnExportCSV');
        if(btnExportCSV) btnExportCSV.addEventListener('click', () => { if(!isMaster)return; const dados=getHistoricoFiltrado().map(c=>({Rua:c.rua,Código:c.codigo,Descrição:c.descricao,Embalagem:c.embalagem,Quantidade:c.quantidade,Data:c.data||'',Hora:c.hora||'',Observações:c.observacoes||'',Matrícula:c.usuario||'',Usuário:c.usuarioNome||'',Contagem:(c.contagem||1)+'ª'})); if(!dados.length)return; const cab=Object.keys(dados[0]).join(';'); Utils.downloadBlob(new Blob(['\uFEFF'+[cab,...dados.map(d=>Object.values(d).map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(';'))].join('\n')],{type:'text/csv;charset=utf-8;'}),'contagem.csv'); });

        // ============ EXPORT EXCEL ============
        const btnExportExcel = $('#btnExportExcel');
        if (btnExportExcel) btnExportExcel.addEventListener('click', () => {
            if (!isMaster) return;
            if (typeof XLSX === 'undefined') {
                Utils.showToast('❌ Biblioteca Excel não carregada', 'error');
                return;
            }
            const dados = getHistoricoFiltrado().map(c => ({
                Rua: c.rua,
                Código: c.codigo,
                Descrição: c.descricao,
                Embalagem: c.embalagem,
                Quantidade: c.quantidade,
                Data: c.data || '',
                Hora: c.hora || '',
                Observações: c.observacoes || '',
                Matrícula: c.usuario || '',
                Usuário: c.usuarioNome || '',
                Contagem: (c.contagem || 1) + 'ª'
            }));
            if (!dados.length) {
                Utils.showToast('⚠️ Nenhum dado para exportar', 'error');
                return;
            }
            const ws = XLSX.utils.json_to_sheet(dados);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Contagens');
            XLSX.writeFile(wb, `contagem_blmez_${new Date().toISOString().slice(0,10)}.xlsx`);
            Utils.showToast('✅ Excel exportado!', 'success');
        });

        // ============ LIMPAR TODO O HISTÓRICO (NOVO) ============
        const btnLimparHistorico = $('#btnLimparHistorico');
        if (btnLimparHistorico) btnLimparHistorico.addEventListener('click', async () => {
            if (!isMaster) return; // Apenas master pode limpar

            if (state.contagensFinalizadas.length === 0) {
                Utils.showToast('⚠️ O histórico já está vazio.', 'warning');
                return;
            }

            // Primeira confirmação
            if (!confirm('🚨 ATENÇÃO!\n\nIsso apagará TODAS as contagens do banco de dados (Supabase) e do dispositivo.\n\nDeseja continuar?')) {
                return;
            }

            // Segunda confirmação (Digitar LIMPAR)
            const confirmacao = prompt('Para confirmar a exclusão total, digite a palavra LIMPAR (em maiúsculas):');
            if (confirmacao !== 'LIMPAR') {
                Utils.showToast('❌ Exclusão cancelada.', '');
                return;
            }

            // Executa a limpeza
            btnLimparHistorico.disabled = true;
            btnLimparHistorico.textContent = '⏳ Apagando...';

            try {
                // 1. Apaga do Supabase
                if (Database.supabase && navigator.onLine) {
                    await Database.clearAllContagens();
                }

                // 2. Apaga do estado local e do localStorage
                state.contagensFinalizadas = [];
                state.contagensLocal = []; // Limpa também o que estava pendente
                saveContagens();

                // 3. Atualiza a tela
                renderizarHistorico();
                renderizarDashboard();
                atualizarEstatisticas();
                atualizarHistoricoRua();

                Utils.showToast('✅ Histórico limpo com sucesso!', 'success');
            } catch (err) {
                console.error(err);
                Utils.showToast('❌ Erro ao limpar no Supabase: ' + err.message, 'error');
            } finally {
                btnLimparHistorico.disabled = false;
                btnLimparHistorico.textContent = '🗑️ Limpar Tudo';
            }
        });

        // ============ IMPORTAR BASE TXT / EXCEL ============
        const importZone = $('#importZoneMaster');
        const fileInputMaster = $('#fileInputMaster');
        const btnRecarregarBase = $('#btnRecarregarBase');

        if (importZone && fileInputMaster) {
            importZone.addEventListener('click', () => fileInputMaster.click());

            importZone.addEventListener('dragover', (e) => {
                e.preventDefault();
                importZone.classList.add('drag-over');
            });
            importZone.addEventListener('dragleave', () => importZone.classList.remove('drag-over'));
            importZone.addEventListener('drop', (e) => {
                e.preventDefault();
                importZone.classList.remove('drag-over');
                if (e.dataTransfer.files.length > 0) {
                    processarImportacaoBase(e.dataTransfer.files[0]);
                }
            });

            fileInputMaster.addEventListener('change', (e) => {
                if (e.target.files[0]) processarImportacaoBase(e.target.files[0]);
            });
        }

        if (btnRecarregarBase) btnRecarregarBase.addEventListener('click', async () => {
            Utils.showToast('🔄 Recarregando...', '');
            await carregarBaseDoSupabase();
            atualizarInfoImportacao();
            atualizarBaseInfo();
            Utils.showToast('✅ Base recarregada!', 'success');
        });

        // ============ ADICIONAR USUÁRIO ============
        const btnAddUser = $('#btnAddUser');
        if (btnAddUser) btnAddUser.addEventListener('click', async () => {
            const nome = $('#novoNome')?.value.trim();
            const usuario = $('#novoUsuario')?.value.trim();
            const senha = $('#novaSenha')?.value;
            const role = $('#novoRole')?.value || 'user';

            if (!nome || !usuario || !senha) {
                Utils.showToast('⚠️ Preencha nome, matrícula e senha', 'error');
                return;
            }

            const resultado = Auth.cadastrar(nome, usuario, senha);
            if (resultado.sucesso) {
                if (role === 'master') {
                    await Auth.updateUser(usuario, { role: 'master' });
                }
                Utils.showToast('✅ Usuário cadastrado!', 'success');
                $('#novoNome').value = '';
                $('#novoUsuario').value = '';
                $('#novaSenha').value = '';
                $('#novoRole').value = 'user';
                renderizarUsuarios();
            } else {
                Utils.showToast('❌ ' + resultado.mensagem, 'error');
            }
        });

        // ============ CAMERA CONTÍNUO ============
        const btnCameraContinuo = $('#btnCameraContinuo');
        const modoCameraLabel = $('#modoCameraLabel');
        if (btnCameraContinuo) btnCameraContinuo.addEventListener('click', () => {
            const ativo = Camera.toggleContinuous();
            if (modoCameraLabel) modoCameraLabel.textContent = ativo ? 'LIGADO' : 'DESLIGADO';
            Utils.showToast(ativo ? '📷 Modo contínuo ligado' : '📷 Modo contínuo desligado', '');
        });

        // ============ ORDENAÇÃO DE TABELA ============
        document.querySelectorAll('#secaoHistorico thead th[data-sort]').forEach(th => {
            th.addEventListener('click', () => {
                const campo = th.dataset.sort;
                const ordemAtual = th.dataset.ordem || 'asc';
                const novaOrdem = ordemAtual === 'asc' ? 'desc' : 'asc';
                th.dataset.ordem = novaOrdem;

                document.querySelectorAll('#secaoHistorico thead th').forEach(t => {
                    if (t !== th) { t.dataset.ordem = ''; t.textContent = t.textContent.replace(/ [▲▼]$/, ''); }
                });
                th.textContent = th.textContent.replace(/ [▲▼]$/, '') + (novaOrdem === 'asc' ? ' ▲' : ' ▼');

                const lista = [...state.contagensFinalizadas];
                lista.sort((a, b) => {
                    let va = a[campo] || '';
                    let vb = b[campo] || '';
                    if (campo === 'quantidade') { va = Number(va); vb = Number(vb); }
                    if (campo === 'data') { va = new Date(a.dataISO || 0); vb = new Date(b.dataISO || 0); }
                    if (va < vb) return novaOrdem === 'asc' ? -1 : 1;
                    if (va > vb) return novaOrdem === 'asc' ? 1 : -1;
                    return 0;
                });

                const tabelaHistorico = $('#tabelaHistorico');
                if (!tabelaHistorico) return;
                tabelaHistorico.innerHTML = '';
                lista.forEach(c => {
                    const tr = document.createElement('tr');
                    tr.innerHTML = '<td>'+Utils.escapeHTML(c.rua)+'</td><td>'+Utils.escapeHTML(c.codigo)+' ☁️</td><td>'+Utils.escapeHTML(c.descricao)+'</td><td>'+Utils.escapeHTML(c.embalagem)+'</td><td><strong>'+c.quantidade+'</strong></td><td>'+(c.data||'--')+'</td><td>'+(c.hora||'--')+'</td><td>'+Utils.escapeHTML(c.usuarioNome||c.usuario||'--')+'</td><td>'+(c.contagem||1)+'ª</td><td>✅ Finalizada</td><td><button class="btn btn-danger-text btn-sm btn-excluir" data-id="'+c.localId+'">🗑️</button></td>';
                    tabelaHistorico.appendChild(tr);
                });
            });
        });

        // ============ FILTROS DO HISTÓRICO (NOVO) ============
        const filtroRua = $('#filtroRua');
        const filtroCodigo = $('#filtroCodigo');
        const filtroDescricao = $('#filtroDescricao');

        if (filtroRua) filtroRua.addEventListener('input', renderizarHistorico);
        if (filtroCodigo) filtroCodigo.addEventListener('input', renderizarHistorico);
        if (filtroDescricao) filtroDescricao.addEventListener('input', renderizarHistorico);

        // INPUT RUA
        if (inputRua) inputRua.addEventListener('change', atualizarHistoricoRua);
        
        // BOTÃO FINALIZAR
        const btnFinalizarRua = $('#btnFinalizarRua');
        if (btnFinalizarRua) btnFinalizarRua.addEventListener('click', finalizarContagemRua);
        
        // INPUT CÓDIGO
        if (inputCodigo) {
            inputCodigo.addEventListener('input', function() { this.classList.remove('input-success','input-error'); });
            inputCodigo.addEventListener('change', function() { processarCodigo(this.value); });
            inputCodigo.addEventListener('keydown', function(e) { if(e.key==='Enter'){e.preventDefault();processarCodigo(this.value);if(inputDescricao?.value&&inputQuantidade){setTimeout(()=>{inputQuantidade.focus();inputQuantidade.select();},200);}} });
        }
        
        // BOTÃO SALVAR
        const btnSalvar = $('#btnSalvar');
        if(btnSalvar) btnSalvar.addEventListener('click', () => {
            if (state.salvandoContagem) return;
            const rua = inputRua?.value || '';
            const codigo = inputCodigo?.value.trim() || '';
            const desc = inputDescricao?.value.trim() || '';
            const emb = inputEmbalagem?.value.trim() || '';
            const qtd = parseInt(inputQuantidade?.value) || 0;
            const obs = inputObservacoes?.value.trim() || '';
            
            if (!rua || !codigo || !desc || qtd <= 0) { Utils.showToast('⚠️ Preencha todos','error'); return; }
            if (!/^\d+$/.test(codigo)) { Utils.showToast('⚠️ Código apenas números','error'); return; }
            
            state.salvandoContagem = true;
            const dh = Utils.formatDataHora(new Date());
            const contagem = { localId: Utils.generateId(), rua, codigo, descricao: desc, embalagem: emb, quantidade: qtd, observacoes: obs, data: dh.data, hora: dh.hora, dataISO: dh.iso, synced: false, usuario: currentUser.usuario, usuarioNome: currentUser.nome, contagem: 1, finalizada: false };
            
            salvarContagem(contagem).then(res => {
                if (res !== 'cancelar') {
                    Utils.showToast('✅ Salvo!','success');
                    if (inputRua?.value) localStorage.setItem(ULTIMA_RUA_KEY, inputRua.value);
                    const ruaSalva = inputRua?.value || '';
                    
                    if (inputCodigo) { inputCodigo.value = ''; inputCodigo.classList.remove('input-success','input-error'); }
                    if (inputDescricao) { 
                        inputDescricao.value = ''; 
                        inputDescricao.readOnly = true; 
                        inputDescricao.classList.remove('input-warning'); 
                    }
                    if (inputEmbalagem) inputEmbalagem.value = '';
                    if (inputQuantidade) inputQuantidade.value = '1'; 
                    if (inputObservacoes) inputObservacoes.value = '';
                    if (inputRua) inputRua.value = ruaSalva; 
                    
                    const aviso = $('#avisoNaoEncontrado');
                    if (aviso) aviso.style.display = 'none';

                    if (inputCodigo) inputCodigo.focus();
                    atualizarHistoricoRua();
                }
                state.salvandoContagem = false;
            });
        });
        
        // BOTÃO NOVA CONTAGEM
        const btnNovaContagem = $('#btnNovaContagem');
        if(btnNovaContagem) btnNovaContagem.addEventListener('click', () => {
            const ruaAtual = inputRua?.value || '';
            if (inputCodigo) { inputCodigo.value = ''; inputCodigo.classList.remove('input-success','input-error'); }
            if (inputDescricao) { 
                inputDescricao.value = ''; 
                inputDescricao.readOnly = true; 
                inputDescricao.classList.remove('input-warning'); 
            }
            if (inputEmbalagem) inputEmbalagem.value = '';
            if (inputQuantidade) inputQuantidade.value = '1'; 
            if (inputObservacoes) inputObservacoes.value = '';
            if (inputRua) inputRua.value = ruaAtual; 
            
            const aviso = $('#avisoNaoEncontrado');
            if (aviso) aviso.style.display = 'none';

            if (inputCodigo) inputCodigo.focus();
            atualizarHistoricoRua();
        });
        
        // CÂMERA
        const btnCamera = $('#btnCamera');
        const modalCamera = $('#modalCamera');
        if(btnCamera) btnCamera.addEventListener('click', () => { if (Camera.isOpen) { Camera.close(); if (modalCamera) modalCamera.style.display = 'none'; } else { if (modalCamera) modalCamera.style.display = 'flex'; Camera.open($('#cameraVideo'), (codigoLido) => { if (inputCodigo) inputCodigo.value = codigoLido; processarCodigo(codigoLido); if (!Camera.continuousMode && modalCamera) modalCamera.style.display = 'none'; }); } });
        
        const btnFecharCamera = $('#btnFecharCamera');
        if(btnFecharCamera) btnFecharCamera.addEventListener('click', () => { Camera.close(); if (modalCamera) modalCamera.style.display = 'none'; });
        
        // MODAL DUPLICIDADE
        const modalDuplicidade = $('#modalDuplicidade');
        $('#btnEditarExistente')?.addEventListener('click', () => { if (modalDuplicidade) modalDuplicidade.style.display = 'none'; if (state.resolvendoDuplicidade) state.resolvendoDuplicidade('editar'); });
        $('#btnSomarQuantidade')?.addEventListener('click', () => { if (modalDuplicidade) modalDuplicidade.style.display = 'none'; if (state.resolvendoDuplicidade) state.resolvendoDuplicidade('somar'); });
        $('#btnCancelarDuplicidade')?.addEventListener('click', () => { if (modalDuplicidade) modalDuplicidade.style.display = 'none'; state.resolvendoDuplicidade = null; });
        
        document.addEventListener('keydown',(e)=>{if(e.key==='Escape'&&Camera.isOpen){Camera.close();if(modalCamera)modalCamera.style.display = 'none';}});
    }
    
    init();
})();