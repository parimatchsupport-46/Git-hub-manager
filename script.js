'use strict';

// Static-hosted app: encrypted vault credentials are unlocked locally in this browser.
// GitHub/OpenAI requests go directly from this browser.
const API_ROOT = 'https://api.github.com';
const DB_NAME='github-manager-vault';const DB_STORE='encrypted-settings';const VAULT_ID='main';const KDF_ITERATIONS=310000;let vaultWriteQueue=Promise.resolve();
const MAX_FILE_BYTES = 95 * 1024 * 1024;
const MAX_EDIT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TREE_ENTRIES = 100000;
const els = Object.fromEntries([
  'app','loginScreen','loginForm','loginPassword','loginConfirm','vaultTitle','vaultDescription','vaultConfirmField','loginNotice','loginButton','logoutButton','repoSelect','refreshRepos','uploadPermission','folderInput','chooseFolder','folderName','folderSummary','fileCount','excludedCount','excludePatterns','uploadForm','uploadButton','uploadStatus','uploadProgress','progressLabel','progressPercent','progressBar','uploadNotice','repoLink','suggestButton','reviewChangesButton','changeReviewPanel','changeReviewSummary','changeReviewList','changeReviewSearch','selectChangedFiles','selectAllReviewFiles','clearReviewSelection','queueSelectedFiles','changeReviewSelectedCount','closeChangeReview',
  'connectionBadge','repoSearch','activeAccountSelect','addAccountButton','settingsForm','settingsUsername','settingsToken','settingsOpenai','settingsStatus','saveSettings','testConnection','clearCredentials','managerMessage','managerNotice','fileList','emptyState','visibleCount','selectVisible','deleteSelected','selectedCount','deleteAll','breadcrumbs','refreshContents','filePreviewPanel','previewTitle','previewContent','closePreview','editorLanguage','editorPosition','editorFindReplace','editorWordWrap','editorCopyPath','editorDownload','createFolder','replaceFileInput','fileTypeFilter','fileSort','managerAddFiles','managerAddFolder','managerFilesInput','managerFolderInput','managerUploadPanel','managerUploadTarget','managerUploadSummary','managerUploadSelectAll','clearManagerUploads','managerUploadList','managerUploadCount','queueManagerUploads','closeManagerUpload'
].map(id => [id, document.getElementById(id)]));
Object.assign(els, Object.fromEntries([
  'repoSelectUpload','repoSearchUpload','uploadPermissionMirror','homeNotice','fileSearch','createFile','refreshHistory','historySummary','historyList','historyEmpty','saveFileEdit','editorStatus','uploadModeReplace'
].map(id => [id, document.getElementById(id)])));
const state = {
  db:null,key:null,vaultExists:false,credentials: { username: '', token: '', openaiKey: '' }, accounts:[],activeAccountId:null,addingAccount:false,returnAccountId:null,accountEpoch:0,repos: [], selectedRepo: null,
  files: [], currentDir: '', selectedPaths: new Set(), busy: false,
  activityHistory: [], editorPath: null, editorSha: null, editorMode:'100644', editorOriginalContent:'', editorLoadSequence:0, replacementTargetPath:null, uploadJobs:[], uploadRunning:false, uploadRunner:null, reviewRows:[], reviewedRepoName:'', managerUploadRows:[], managerUploadTargetDir:'', managerUploadRepoName:''
};

function showNotice(element, message, type = 'info') {
  element.textContent = message;
  element.className = `notice ${type}`;
  element.hidden = !message;
}
function clearNotice(element) { element.hidden = true; element.textContent = ''; }
function setSettingsStatus(message, type = '') {
  els.settingsStatus.textContent = message;
  els.settingsStatus.className = `settings-status ${type}`.trim();
}
function setProgress(percent, label) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  els.uploadProgress.hidden = false;
  els.progressBar.style.width = `${value}%`;
  els.progressPercent.textContent = `${value}%`;
  els.progressLabel.textContent = label;
}
function setBusy(value) {
  state.busy = value;
  notifyAccounts();
  document.body.classList.toggle('is-busy', value);
  els.uploadButton.disabled = value || !state.selectedRepo || !includedLocalFiles().length || !canWrite(state.selectedRepo);
  els.refreshRepos.disabled = value;
  els.refreshContents.disabled = value;
  if(els.createFile)els.createFile.disabled=value||hasPendingRepoUpload();
  if(els.createFolder)els.createFolder.disabled=value||hasPendingRepoUpload();
  if(els.managerAddFiles)els.managerAddFiles.disabled=value||!canWrite();
  if(els.managerAddFolder)els.managerAddFolder.disabled=value||!canWrite();
  if(els.deleteSelected)els.deleteSelected.disabled=value||hasPendingRepoUpload()||!canWrite()||!state.selectedPaths.size;
  if(els.deleteAll)els.deleteAll.disabled=value||hasPendingRepoUpload()||!state.selectedRepo||!canWrite(state.selectedRepo)||!state.files.length;
  els.replaceFileInput.disabled=value;
  els.chooseFolder.disabled = value;
  els.suggestButton.disabled = value;
  els.reviewChangesButton.disabled = value || !state.selectedRepo || !selectedSourceCount();
  els.selectChangedFiles.disabled = value;
  els.selectAllReviewFiles.disabled = value;
  els.clearReviewSelection.disabled = value;
  els.queueSelectedFiles.disabled = value || !state.reviewRows.some(row=>row.checked) || !canWrite(state.selectedRepo);
}
function goPage(page) {
  document.querySelectorAll('[data-page-panel]').forEach(panel => {
    const active = panel.dataset.pagePanel === page;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });
  document.querySelectorAll('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  if (page === 'manager' && state.selectedRepo && !state.files.length) refreshContents();
  if (page === 'history' && state.selectedRepo) refreshHistory();
}

// ---- Passphrase-unlocked, encrypted browser vault (works on Vercel HTTPS) ----
function openDatabase(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,1);req.onupgradeneeded=()=>req.result.createObjectStore(DB_STORE,{keyPath:'id'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||new Error('Could not open browser vault storage.'));});}
function readVaultRecord(){return new Promise((resolve,reject)=>{const req=state.db.transaction(DB_STORE,'readonly').objectStore(DB_STORE).get(VAULT_ID);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error||new Error('Could not read the vault.'));});}
function writeVaultRecord(record){return new Promise((resolve,reject)=>{const tx=state.db.transaction(DB_STORE,'readwrite');tx.objectStore(DB_STORE).put(record);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error||new Error('Could not save encrypted credentials.'));tx.onabort=()=>reject(tx.error||new Error('Vault update was cancelled.'));});}
function bytesToB64(bytes){let s='';for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s);}
function b64ToBytes(value){return Uint8Array.from(atob(value),c=>c.charCodeAt(0));}
async function deriveVaultKey(passphrase,salt,iterations=KDF_ITERATIONS){const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(passphrase),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
function newAccountId(){return crypto.randomUUID?crypto.randomUUID():bytesToB64(crypto.getRandomValues(new Uint8Array(18)));}
function accountPublicList(){return state.accounts.map(({id,username,selectedRepo})=>({id,username,selectedRepo}));}
function notifyAccounts(){
  const accounts=accountPublicList();
  if(els.activeAccountSelect){els.activeAccountSelect.replaceChildren();if(!accounts.length){const option=document.createElement('option');option.value='';option.textContent=state.addingAccount?'Adding account…':'No saved accounts';els.activeAccountSelect.append(option);}else accounts.forEach(account=>{const option=document.createElement('option');option.value=account.id;option.textContent=account.selectedRepo?`${account.username} · ${account.selectedRepo}`:account.username;els.activeAccountSelect.append(option);});els.activeAccountSelect.value=state.activeAccountId||'';els.activeAccountSelect.disabled=!accounts.length||state.addingAccount||state.busy;}
  if(els.addAccountButton){const symbol=document.createElement('span');symbol.setAttribute('aria-hidden','true');symbol.textContent=state.addingAccount?'×':'+';const label=document.createElement('span');label.className='account-add-label';label.textContent=state.addingAccount?'Cancel':'Add account';els.addAccountButton.replaceChildren(symbol,label);els.addAccountButton.disabled=state.busy;els.addAccountButton.title=state.addingAccount?'Cancel adding account':'Add another GitHub account';}
  window.dispatchEvent(new CustomEvent('ghpm:accounts',{detail:{accounts,activeAccountId:state.activeAccountId,addingAccount:state.addingAccount,busy:state.busy}}));
}
function persistVaultPayload(payload){if(!state.key)return Promise.reject(new Error('Unlock the vault before saving settings.'));const serialized=JSON.stringify(payload);const task=vaultWriteQueue.catch(()=>{}).then(async()=>{const prior=await readVaultRecord();if(!prior)throw new Error('Encrypted vault record is missing.');const iv=crypto.getRandomValues(new Uint8Array(12));const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},state.key,new TextEncoder().encode(serialized));await writeVaultRecord({id:VAULT_ID,version:2,iterations:prior.iterations||KDF_ITERATIONS,salt:prior.salt,iv:bytesToB64(iv),ciphertext:bytesToB64(new Uint8Array(cipher))});});vaultWriteQueue=task;return task;}
async function saveEncryptedSettings(settings){
  if(!state.key)throw new Error('Unlock the vault before saving settings.');
  let id=state.activeAccountId;const current=state.accounts.find(a=>a.id===id);
  if(state.addingAccount&&state.accounts.some(a=>a.username?.toLowerCase()===settings.username?.toLowerCase()))throw new Error('This GitHub account is already saved. Switch to it from the account menu instead.');
  if(state.addingAccount||!id){id=newAccountId();state.addingAccount=false;}
  else if(current&&settings.username&&current.username.toLowerCase()!==settings.username.toLowerCase())throw new Error('This changes the account username. Use “Add account” to connect another GitHub account without replacing this one.');
  const next={...settings,id};
  if(!next.username||!next.token){state.accounts=state.accounts.filter(a=>a.id!==id);if(state.activeAccountId===id){state.activeAccountId=state.accounts[0]?.id||null;state.credentials=state.accounts.find(a=>a.id===state.activeAccountId)||{username:'',token:'',openaiKey:'',selectedRepo:''};}}
  else{const index=state.accounts.findIndex(a=>a.id===id);if(index<0)state.accounts.push(next);else state.accounts[index]=next;state.activeAccountId=id;state.credentials=next;}
  state.returnAccountId=null;
  await persistVaultPayload({schemaVersion:2,accounts:state.accounts,activeAccountId:state.activeAccountId});notifyAccounts();
}

function configureVaultScreen(exists){state.vaultExists=exists;els.vaultConfirmField.hidden=exists;els.vaultTitle.textContent=exists?'Unlock your vault':'Create your local vault';els.vaultDescription.textContent=exists?'Enter your vault passphrase to unlock all saved GitHub accounts and their optional OpenAI keys.':'Set a passphrase once. Save multiple GitHub accounts; their tokens and optional OpenAI keys stay encrypted in this browser.';els.loginButton.textContent=exists?'Unlock vault':'Create encrypted vault';els.loginPassword.autocomplete=exists?'current-password':'new-password';}
async function initializeVault(){els.loginScreen.hidden=false;els.app.hidden=true;if(!window.isSecureContext||!window.crypto?.subtle||!window.indexedDB){showNotice(els.loginNotice,'Browser encryption is unavailable here. Open the deployed app over HTTPS in a current browser.','error');els.loginButton.disabled=true;return;}try{state.db=await openDatabase();const record=await readVaultRecord();configureVaultScreen(Boolean(record));}catch(error){showNotice(els.loginNotice,error.message,'error');}}
async function createVault(passphrase){const salt=crypto.getRandomValues(new Uint8Array(16));state.key=await deriveVaultKey(passphrase,salt);state.accounts=[];state.activeAccountId=null;state.addingAccount=false;state.credentials={username:'',token:'',openaiKey:'',selectedRepo:''};const iv=crypto.getRandomValues(new Uint8Array(12));const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},state.key,new TextEncoder().encode(JSON.stringify({schemaVersion:2,accounts:[],activeAccountId:null})));await writeVaultRecord({id:VAULT_ID,version:2,iterations:KDF_ITERATIONS,salt:bytesToB64(salt),iv:bytesToB64(iv),ciphertext:bytesToB64(new Uint8Array(cipher))});state.vaultExists=true;notifyAccounts();enterApp();goPage('settings');}
async function unlockVault(passphrase,record){const iterations=record.iterations||KDF_ITERATIONS;state.key=await deriveVaultKey(passphrase,b64ToBytes(record.salt),iterations);const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:b64ToBytes(record.iv)},state.key,b64ToBytes(record.ciphertext));const saved=JSON.parse(new TextDecoder().decode(plain));if(Array.isArray(saved.accounts)){state.accounts=saved.accounts;state.activeAccountId=saved.activeAccountId||state.accounts[0]?.id||null;}else{const legacy=saved;if(legacy.username&&legacy.token){const migrated={...legacy,id:newAccountId()};state.accounts=[migrated];state.activeAccountId=migrated.id;}else{state.accounts=[];state.activeAccountId=null;}}state.addingAccount=false;state.credentials={...(state.accounts.find(a=>a.id===state.activeAccountId)||{username:'',token:'',openaiKey:'',selectedRepo:''})};state.vaultExists=true;await persistVaultPayload({schemaVersion:2,accounts:state.accounts,activeAccountId:state.activeAccountId});notifyAccounts();enterApp();}

function enterApp(){els.loginScreen.hidden=true;els.app.hidden=false;els.loginPassword.value='';els.loginConfirm.value='';fillSettingsForm();if(state.credentials.token&&state.credentials.username){els.connectionBadge.querySelector('span').textContent='Connecting…';refreshRepositories();}else{els.connectionBadge.classList.add('offline');els.connectionBadge.querySelector('span').textContent='Setup needed';renderRepoOptions('Save GitHub credentials in Settings');goPage('settings');}}
async function switchAccount(id){if(state.busy)return;const next=state.accounts.find(a=>a.id===id);if(!next||state.activeAccountId===id&&!state.addingAccount)return;if(state.editorPath&&editorIsDirty()&&!window.confirm(`Discard unsaved changes to “${state.editorPath}” before switching accounts?`)){notifyAccounts();return;}state.accountEpoch++;state.activeAccountId=id;state.addingAccount=false;state.returnAccountId=null;state.credentials={...next};state.repos=[];state.selectedRepo=null;clearManagerUploadStage();state.files=[];state.currentDir='';state.selectedPaths.clear();state.reviewRows=[];state.reviewedRepoName='';els.changeReviewPanel.hidden=true;state.repoSearch='';if(els.repoSearch)els.repoSearch.value='';if(els.repoSearchUpload)els.repoSearchUpload.value='';els.filePreviewPanel.hidden=true;state.editorPath=null;state.editorSha=null;state.editorOriginalContent='';state.editorLoadSequence++;fillSettingsForm();renderRepoOptions('Connecting to selected account…');goPage('home');els.connectionBadge.classList.add('offline');els.connectionBadge.querySelector('span').textContent='Connecting…';await persistVaultPayload({schemaVersion:2,accounts:state.accounts,activeAccountId:state.activeAccountId});notifyAccounts();if(state.credentials.token)await refreshRepositories();else{els.connectionBadge.querySelector('span').textContent='Setup needed';goPage('settings');}}
function addAccount(){if(state.busy||state.addingAccount)return;if(state.editorPath&&editorIsDirty()&&!window.confirm(`Discard unsaved changes to “${state.editorPath}” before adding an account?`))return;state.accountEpoch++;state.returnAccountId=state.activeAccountId;state.activeAccountId=null;state.addingAccount=true;state.credentials={username:'',token:'',openaiKey:'',selectedRepo:''};state.repos=[];state.selectedRepo=null;clearManagerUploadStage();state.files=[];state.selectedPaths.clear();fillSettingsForm();setSettingsStatus('Add another GitHub account. Your existing saved accounts will stay connected.');els.connectionBadge.classList.add('offline');els.connectionBadge.querySelector('span').textContent='Adding account';goPage('settings');notifyAccounts();}
async function cancelAddAccount(){if(state.busy)return;const back=state.returnAccountId;state.addingAccount=false;state.activeAccountId=null;state.returnAccountId=null;const account=state.accounts.find(a=>a.id===back);state.credentials={username:'',token:'',openaiKey:'',selectedRepo:''};fillSettingsForm();notifyAccounts();if(account)await switchAccount(account.id);else goPage('settings');}
function signOut(){if(state.uploadRunning){showNotice(els.homeNotice,'An upload is running in the background. Let it finish before signing out.','info');return;}if(state.editorPath&&editorIsDirty()&&!window.confirm(`Discard unsaved changes to “${state.editorPath}” and sign out?`))return;if(state.uploadJobs.some(job=>job.status==='queued')&&!window.confirm('There are queued uploads. Signing out will cancel them. Continue?'))return;state.uploadJobs=[];notifyUploadJobs();state.accountEpoch++;state.key=null;state.credentials={username:'',token:'',openaiKey:''};state.repos=[];state.selectedRepo=null;state.files=[];state.selectedPaths.clear();els.settingsUsername.value='';els.settingsToken.value='';els.settingsOpenai.value='';els.app.hidden=true;els.loginScreen.hidden=false;els.loginPassword.value='';els.loginConfirm.value='';els.connectionBadge.classList.add('offline');configureVaultScreen(true);els.loginPassword.focus();}
async function submitVaultForm(event){event.preventDefault();clearNotice(els.loginNotice);const pass=els.loginPassword.value;if(pass.length<10)return showNotice(els.loginNotice,'Use a passphrase with at least 10 characters.','error');els.loginButton.disabled=true;try{if(state.vaultExists){const record=await readVaultRecord();await unlockVault(pass,record);}else{if(pass!==els.loginConfirm.value)return showNotice(els.loginNotice,'Passphrases do not match.','error');await createVault(pass);}}catch(error){state.key=null;showNotice(els.loginNotice,state.vaultExists?'That passphrase is incorrect or the vault is damaged.':'Could not create the vault: '+error.message,'error');}finally{els.loginButton.disabled=false;els.loginButton.textContent=state.vaultExists?'Unlock vault':'Create encrypted vault';}}

// ---- GitHub REST API ----
async function githubRequest(path, options = {}, tokenOverride = '') {
  const token = tokenOverride || state.credentials.token;
  if (!token) throw new Error('Save a GitHub token in Settings first.');
  let response;const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),60000);
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      ...options,signal:options.signal||controller.signal,
      headers: {
        Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {})
      }
    });
  } catch (error) {
    if(error?.name==='AbortError')throw new Error(`GitHub request timed out after 60 seconds (${options.method||'GET'} ${path}). Check your connection, then retry the failed job.`);
    throw new Error('Could not reach GitHub. Check your internet connection and browser network permissions.');
  } finally { clearTimeout(timer); }
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw }; }
  if (!response.ok) {
    let message = data.message || `GitHub returned HTTP ${response.status}.`;
    if (response.status === 401) message = 'GitHub rejected the token. Check that it is active and correct.';
    const permissionError = /resource not accessible by personal access token|permission to .* denied/i.test(message);
    const rateLimit = /rate limit/i.test(message) || response.headers.get('x-ratelimit-remaining') === '0';
    if (response.status === 403 && permissionError) message = `Token permission denied. Check repository access, Contents read/write, and organization approval/SSO. GitHub says: ${message}`;
    else if (response.status === 403 && rateLimit) {
      const reset = response.headers.get('x-ratelimit-reset');
      message = `GitHub API rate limit reached${reset ? `; try again after ${new Date(Number(reset) * 1000).toLocaleTimeString()}` : ''}. ${message}`;
    }
    if (response.status === 404) message = 'Repository or branch not found, or your token cannot access it.';
    throw new Error(`${message} (request: ${options.method || 'GET'} ${path})`);
  }
  return data;
}
function jsonBody(body) { return JSON.stringify(body); }
function apiRepoPath(repo = state.selectedRepo) {
  if (!repo) throw new Error('Select a repository first.');
  return `/repos/${encodeURIComponent(repo.owner.login || repo.owner)}/${encodeURIComponent(repo.name)}`;
}
function encodeBranch(branch) { return branch.split('/').map(encodeURIComponent).join('/'); }
function getDefaultBranch(repo = state.selectedRepo) { return repo?.default_branch || 'main'; }
function canWrite(repo = state.selectedRepo) { return Boolean(repo && (!repo.permissions || repo.permissions.push !== false)); }
function hasPendingRepoUpload(repo=state.selectedRepo){return Boolean(repo&&state.uploadJobs.some(job=>job.repo.full_name===repo.full_name&&(job.status==='queued'||job.status==='running')));}
function guardRepoMutation(){if(!hasPendingRepoUpload())return true;showNotice(els.managerNotice,'A project upload for this repository is queued or running. Wait for it to finish before making another commit, to avoid a branch conflict.','info');return false;}

async function getUser() { return githubRequest('/user'); }
async function fetchAllRepositories(epoch=state.accountEpoch) {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    if(epoch!==state.accountEpoch)return [];
    const part = await githubRequest(`/user/repos?visibility=all&affiliation=owner%2Ccollaborator%2Corganization_member&sort=full_name&per_page=100&page=${page}`);
    if(epoch!==state.accountEpoch)return [];
    all.push(...part);
    if (part.length < 100) break;
  }
  return all;
}
function repoLabel(repo) { return `${repo.full_name}${repo.private ? ' · private' : ''}${canWrite(repo) ? '' : ' · read-only'}`; }
function renderRepoOptions(placeholder = 'Select a repository…') {
  const prior = state.credentials.selectedRepo || state.selectedRepo?.full_name || '';
  const selected = state.repos.find(repo => repo.full_name === prior) || state.repos.find(canWrite) || state.repos[0] || null;
  const query = (els.repoSearch?.value || els.repoSearchUpload?.value || '').trim().toLocaleLowerCase();
  const matches = state.repos.filter(repo => !query || [repo.full_name,repo.name,repo.description,repo.language].filter(Boolean).some(value => value.toLocaleLowerCase().includes(query)));
  const visibleRepos = selected && !matches.some(repo => repo.full_name === selected.full_name) ? [selected,...matches] : matches;
  [els.repoSelect, els.repoSelectUpload].filter(Boolean).forEach(select => {
    select.replaceChildren();
    const first = document.createElement('option'); first.value = '';
    first.textContent = query && !matches.length ? 'No repositories match this search' : placeholder;
    select.append(first);
    visibleRepos.forEach(repo => { const option=document.createElement('option');option.value=repo.full_name;option.textContent=repoLabel(repo);select.append(option); });
    select.disabled = !state.repos.length;
    select.value = selected?.full_name || '';
  });
  state.selectedRepo = selected;
  if (selected) { state.credentials.selectedRepo = selected.full_name; if(state.key)saveEncryptedSettings(state.credentials).catch(()=>{}); }
  updateSelectedRepoUI();
}

async function refreshRepositories() {
  const epoch=state.accountEpoch;
  if (!state.credentials.token) { renderRepoOptions('Set up GitHub credentials in Settings'); return; }
  els.refreshRepos.disabled = true;
  els.connectionBadge.classList.add('offline');
  els.connectionBadge.querySelector('span').textContent = 'Connecting…';
  try {
    const me = await getUser();
    if(epoch!==state.accountEpoch)return;
    if (me.login.toLowerCase() !== state.credentials.username.toLowerCase()) throw new Error(`Token account is “${me.login}”, but Settings username is “${state.credentials.username}”.`);
    state.repos = await fetchAllRepositories(epoch);
    if(epoch!==state.accountEpoch)return;
    renderRepoOptions(state.repos.length ? 'Select a repository…' : 'No accessible repositories found');
    els.connectionBadge.classList.remove('offline');
    els.connectionBadge.querySelector('span').textContent = `${me.login} · ${state.repos.length} repos`;
    if (!state.repos.length) {
      els.uploadPermission.textContent = 'No accessible repositories found. Check token repository access and permissions.';
      if (!els.managerNotice.hidden) showNotice(els.managerNotice, 'No accessible repositories were returned by GitHub.', 'info');
    }
    if (document.querySelector('[data-page-panel="manager"]').classList.contains('active') && state.selectedRepo) await refreshContents();
  } catch (error) {
    if(epoch!==state.accountEpoch)return;
    els.connectionBadge.classList.add('offline');
    els.connectionBadge.querySelector('span').textContent = 'Connection failed';
    renderRepoOptions('Could not load repositories');
    showNotice(els.uploadNotice, error.message, 'error');
    showNotice(els.managerNotice, error.message, 'error');
  } finally { if(epoch===state.accountEpoch){els.refreshRepos.disabled = false; updateSelectedRepoUI();} }
}
function updateSelectedRepoUI() {
  const repo = state.selectedRepo;
  els.uploadButton.disabled = state.busy || !repo || !includedLocalFiles().length || !canWrite(repo);
  els.reviewChangesButton.disabled=state.busy||!repo||!selectedSourceCount()||!includedLocalFiles().length;
  const permissionText = !repo ? 'Save GitHub credentials and select a repository.'
    : canWrite(repo) ? `${repo.full_name} · ${getDefaultBranch(repo)} branch · write access available.`
    : `${repo.full_name} is read-only for this token; select a repository with write access.`;
  els.uploadPermission.textContent = permissionText;
  if (els.uploadPermissionMirror) els.uploadPermissionMirror.textContent = permissionText;
  [els.repoSelect,els.repoSelectUpload].filter(Boolean).forEach(select=>{if(repo)select.value=repo.full_name;});
  const repoBusy=hasPendingRepoUpload(repo);
  els.deleteSelected.disabled = state.busy || repoBusy || !repo || !canWrite(repo) || state.selectedPaths.size === 0;
  els.deleteAll.disabled = state.busy || repoBusy || !repo || !canWrite(repo) || state.files.length === 0;
  if(els.createFile)els.createFile.disabled=state.busy||repoBusy||!canWrite(repo);
  if(els.createFolder)els.createFolder.disabled=state.busy||repoBusy||!canWrite(repo);
  if(els.managerAddFiles)els.managerAddFiles.disabled=state.busy||!canWrite(repo);
  if(els.managerAddFolder)els.managerAddFolder.disabled=state.busy||!canWrite(repo);
}

// ---- Repository upload (single tree + commit, preserving other paths) ----
let selectedLocalFiles = [];
let selectedProjectName = '';
function parsePatterns() { return els.excludePatterns.value.split(/\r?\n/).map(x => x.trim().replace(/^\/+|\/+$/g,'')).filter(Boolean); }
function globRegex(pattern) { return new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.')}$`,'i'); }
function isExcluded(path, patterns) { return patterns.some(pattern => { const re=globRegex(pattern); return re.test(path)||path.split('/').some(part=>re.test(part)); }); }
function selectedSourceCount(){return selectedLocalFiles.length;}
function isGitMetadataPath(path){return String(path||'').split('/').some(part=>part.toLowerCase()==='.git');}
function normalizeGitTreePath(input){
  if(typeof input!=='string'||!input)return {path:'',error:'path is empty'};
  const path=input.split(String.fromCharCode(92)).join('/');
  if(path.startsWith('/')||(/^[A-Za-z]:$/.test(path.slice(0,2))&&path[2]==='/'))return {path,error:'absolute paths are not allowed'};
  if(path.endsWith('/'))return {path,error:'path ends with a slash'};
  if([...path].some(char=>char.charCodeAt(0)<32))return {path,error:'path contains a control character'};
  const parts=path.split('/');if(parts.some(part=>!part))return {path,error:'path contains an empty component'};
  if(parts.some(part=>part==='..'))return {path,error:'path contains a .. component'};
  const normalized=parts.filter(part=>part!=='.').join('/');
  if(!normalized)return {path:'',error:'path resolves to the repository root'};
  if(isGitMetadataPath(normalized))return {path:normalized,error:'.git metadata cannot be uploaded to a repository tree'};
  return {path:normalized,error:''};
}
function gitTreePathError(input){return normalizeGitTreePath(input).error;}
function selectedPathsForSuggestions(){return selectedLocalFiles.map(file=>{const raw=file.webkitRelativePath||file.name;const parts=raw.split('/');return parts.length>1?parts.slice(1).join('/'):raw;});}
function includedLocalFiles() {
  const patterns=parsePatterns();
  const entries=selectedLocalFiles.map(file=>{const raw=file.webkitRelativePath||file.name;const parts=raw.split('/');const normalized=normalizeGitTreePath(parts.length>1?parts.slice(1).join('/'):raw);return {file,path:normalized.path,pathError:normalized.error};});
  return entries.filter(item=>item.path&&!item.pathError&&!isExcluded(item.path,patterns));
}
function updateLocalSelection() {
  const included=includedLocalFiles();const total=selectedSourceCount();const excluded=total-included.length;
  els.fileCount.textContent=`${included.length} ${included.length===1?'file':'files'} included`;
  els.excludedCount.textContent=` · ${excluded} excluded`;
  els.folderSummary.hidden=!total;
  els.reviewChangesButton.disabled=state.busy||!state.selectedRepo||!included.length;
  if(total&&included.length===0) els.uploadStatus.textContent='All selected files are excluded. Update the exclusion list to continue.';
  else if(total) els.uploadStatus.textContent='Project selected. Check the destination and exclusions, then add it to the upload queue.';
  updateSelectedRepoUI();
}
async function gitBlobSha(file){
  const content=new Uint8Array(await file.arrayBuffer());const header=new TextEncoder().encode(`blob ${content.length}\0`);const bytes=new Uint8Array(header.length+content.length);bytes.set(header);bytes.set(content,header.length);
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-1',bytes));return [...digest].map(value=>value.toString(16).padStart(2,'0')).join('');
}
function renderChangeReview(){
  const query=(els.changeReviewSearch.value||'').trim().toLocaleLowerCase();const matches=state.reviewRows.filter(row=>!query||row.path.toLocaleLowerCase().includes(query));
  const shown=matches.slice(0,500);els.changeReviewList.replaceChildren();
  if(!shown.length){const empty=document.createElement('div');empty.className='change-review-empty';empty.textContent=query?'No files match this filter.':'No local files to review.';els.changeReviewList.append(empty);}
  else{
    const fragment=document.createDocumentFragment();
    shown.forEach(row=>{const label=document.createElement('label');label.className=`change-review-row status-${row.status}`;const input=document.createElement('input');input.type='checkbox';input.checked=row.checked;input.disabled=row.status==='too-large'||state.busy;input.dataset.reviewPath=row.path;const path=document.createElement('span');path.className='change-review-path';path.textContent=row.path;path.title=row.path;const badge=document.createElement('span');badge.className=`change-review-badge badge-${row.status}`;badge.textContent=row.status==='new'?'New':row.status==='changed'?'Changed':row.status==='same'?'Unchanged':'Too large';label.append(input,path,badge);fragment.append(label);});
    els.changeReviewList.append(fragment);
    if(matches.length>shown.length){const more=document.createElement('div');more.className='change-review-more';more.textContent=`Showing ${shown.length} of ${matches.length} matches. Refine the search to see more.`;els.changeReviewList.append(more);}
  }
  const changed=state.reviewRows.filter(row=>row.status==='new'||row.status==='changed').length;const same=state.reviewRows.filter(row=>row.status==='same').length;const oversized=state.reviewRows.filter(row=>row.status==='too-large').length;const checked=state.reviewRows.filter(row=>row.checked).length;
  els.changeReviewSummary.textContent=`${changed} new/changed · ${same} unchanged · ${oversized} over the per-file limit`;
  els.changeReviewSelectedCount.textContent=`${checked} file${checked===1?'':'s'} selected`;
  els.queueSelectedFiles.disabled=state.busy||checked===0||!canWrite(state.selectedRepo)||state.reviewedRepoName!==state.selectedRepo?.full_name;
}
async function reviewFileChanges(){
  const repo=state.selectedRepo;const local=includedLocalFiles();
  if(!repo)return showNotice(els.uploadNotice,'Select a destination repository first.','error');
  if(!state.credentials.token)return showNotice(els.uploadNotice,'Connect a GitHub account first.','error');
  if(!local.length)return showNotice(els.uploadNotice,'Choose a project folder with files to compare.','error');
  if(local.length>10000)return showNotice(els.uploadNotice,'Change review is limited to 10,000 files at a time. Exclude generated/dependency files or use a smaller folder.','error');
  state.reviewRows=[];state.reviewedRepoName='';els.changeReviewPanel.hidden=false;els.changeReviewList.replaceChildren();els.changeReviewSummary.textContent='Loading repository files…';els.reviewChangesButton.disabled=true;els.reviewChangesButton.textContent='Comparing…';setBusy(true);
  const epoch=state.accountEpoch;
  try{
    await loadRepositoryFiles(repo,epoch);if(epoch!==state.accountEpoch)return;
    const remote=new Map(state.files.map(file=>[file.path,file.sha]));const rows=local.map(item=>({file:item.file,path:item.path,status:'pending',checked:false}));
    let next=0,done=0;const worker=async()=>{while(next<rows.length){const row=rows[next++];if(row.file.size>MAX_FILE_BYTES){row.status='too-large';}else{const sha=await gitBlobSha(row.file);row.status=remote.has(row.path)?(remote.get(row.path)===sha?'same':'changed'):'new';row.checked=row.status==='new'||row.status==='changed';}done++;if(done===rows.length||done%25===0)els.changeReviewSummary.textContent=`Comparing local files… ${done} of ${rows.length}`;}};
    await Promise.all(Array.from({length:Math.min(2,rows.length)},worker));if(epoch!==state.accountEpoch)return;
    state.reviewRows=rows;state.reviewedRepoName=repo.full_name;els.changeReviewPanel.hidden=false;renderChangeReview();
  }catch(error){if(epoch===state.accountEpoch){showNotice(els.uploadNotice,`Could not compare files: ${error.message}`,'error');els.changeReviewSummary.textContent='Comparison could not be completed.';}}
  finally{setBusy(false);els.reviewChangesButton.textContent='Review & select file changes';els.reviewChangesButton.disabled=!state.selectedRepo||!includedLocalFiles().length;}
}
function queueReviewedFiles(){
  const selected=state.reviewRows.filter(row=>row.checked&&row.status!=='too-large').map(row=>({file:row.file,path:row.path}));
  if(!selected.length)return showNotice(els.uploadNotice,'Select at least one file to update.','error');
  if(state.reviewedRepoName!==state.selectedRepo?.full_name)return showNotice(els.uploadNotice,'The selected repository changed. Review the files again before queueing.','error');
  const name=selectedProjectName||(selectedLocalFiles[0]?.webkitRelativePath||'').split('/')[0]||els.folderName.textContent||'project';
  enqueueUploadEntries(selected,name,false,{clearSource:false,operationLabel:'Selected updates'});
}

function fileBase64(bytes) { let s=''; for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000)); return btoa(s); }
function encodeRepoPath(path) { return path.split('/').map(encodeURIComponent).join('/'); }
async function mapConcurrent(items, limit, work, progress) {
  let next=0,done=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const i=next++;items[i].sha=await work(items[i]);progress(++done,items.length);}}));
}
function uploadJobSnapshot(job){return {id:job.id,projectName:job.projectName,repo:job.repo.full_name,account:job.accountUsername,mode:job.operationLabel||(job.replaceMode?'Replace':'Upload'),status:job.status,progress:job.progress,message:job.message,error:job.error||'',createdAt:job.createdAt};}
function notifyUploadJobs(){const repoBusy=hasPendingRepoUpload();if(els.filePreviewPanel&&!els.filePreviewPanel.hidden)els.saveFileEdit.disabled=state.busy||repoBusy||!canWrite()||!editorIsDirty();if(els.createFile)els.createFile.disabled=state.busy||repoBusy||!canWrite();if(els.createFolder)els.createFolder.disabled=state.busy||repoBusy||!canWrite();if(els.deleteSelected)els.deleteSelected.disabled=state.busy||repoBusy||!canWrite()||!state.selectedPaths.size;if(els.deleteAll)els.deleteAll.disabled=state.busy||repoBusy||!canWrite()||!state.files.length;window.dispatchEvent(new CustomEvent('ghpm:upload-jobs',{detail:state.uploadJobs.map(uploadJobSnapshot)}));}
function updateUploadJob(id,patch){const job=state.uploadJobs.find(item=>item.id===id);if(!job)return;Object.assign(job,patch);notifyUploadJobs();}
function enqueueUpload(event){
  event.preventDefault();const included=includedLocalFiles();const projectName=selectedProjectName||(selectedLocalFiles[0]?.webkitRelativePath||'').split('/')[0]||els.folderName.textContent||'project';
  const replaceMode=document.querySelector('input[name="uploadMode"]:checked')?.value==='replace';
  enqueueUploadEntries(included,projectName,replaceMode,{clearSource:true,operationLabel:replaceMode?'Replace':'Upload'});
}
function enqueueUploadEntries(included,projectName,replaceMode,{clearSource=false,operationLabel='Upload',noticeElement=els.uploadNotice}={}){
  clearNotice(noticeElement);els.repoLink.hidden=true;const repo=state.selectedRepo;
  if(!repo)return showNotice(noticeElement,'Select a repository first.','error');
  if(!state.credentials.token)return showNotice(noticeElement,'Connect and select the GitHub account to use for this upload.','error');
  if(!canWrite(repo))return showNotice(noticeElement,'This token has read-only access to the selected repository.','error');
  if(!included.length)return showNotice(noticeElement,'Select at least one included file.','error');
  for(const item of included){const normalized=normalizeGitTreePath(item.path);if(normalized.error)return showNotice(noticeElement,`Cannot upload “${item.path}”: ${normalized.error}. Remove or rename that path and try again.`,'error');item.path=normalized.path;}
  const huge=included.find(item=>item.file.size>MAX_FILE_BYTES);if(huge)return showNotice(noticeElement,`“${huge.path}” exceeds the 95 MB per-file limit. Exclude or reduce it first.`,'error');
  if(included.length>MAX_TREE_ENTRIES)return showNotice(noticeElement,'GitHub tree limit is 100,000 entries; exclude some files and upload in batches.','error');
  if(replaceMode&&!window.confirm(`Queue replacement for ${repo.full_name}? Tracked files not in “${projectName}” will be removed after this job checks the repository.`))return;
  const job={id:newAccountId(),repo:{...repo,owner:{...repo.owner}},accountId:state.activeAccountId,accountUsername:state.credentials.username,token:state.credentials.token,files:included.map(item=>({file:item.file,path:item.path})),projectName,replaceMode,operationLabel,status:'queued',progress:0,message:'Waiting in upload queue',error:'',createdAt:Date.now()};
  state.uploadJobs.push(job);notifyUploadJobs();
  // Start the worker before clearing the picker UI so a later UI error cannot strand a queued job.
  void processUploadQueue();
  showNotice(noticeElement,`“${projectName}” (${included.length} selected file${included.length===1?'':'s'}) added to the background queue. You can keep working.`,'success');
  if(clearSource){selectedLocalFiles=[];selectedProjectName='';state.reviewRows=[];state.reviewedRepoName='';els.folderName.textContent='Select a project folder';els.folderHelp.textContent='Choose a project folder from your device.';els.folderSummary.hidden=true;els.changeReviewPanel.hidden=true;els.uploadProgress.hidden=true;updateLocalSelection();}
}

async function runUploadJob(job){
  const request=(path,options={})=>githubRequest(path,options,job.token);
  const repo=job.repo;const included=job.files;const projectName=job.projectName;const replaceMode=job.replaceMode;
  for(const item of included){const normalized=normalizeGitTreePath(item.path);if(normalized.error)throw new Error(`Cannot upload “${item.path}”: ${normalized.error}.`);item.path=normalized.path;}
  const progress=(value,message)=>updateUploadJob(job.id,{progress:Math.max(0,Math.min(100,Math.round(value))),message});
  let bootstrappedPath=null;
  progress(1,'Checking repository access…');
  const repositoryPath=apiRepoPath(repo);const current=await request(repositoryPath);
  if(current.permissions?.push===false)throw new Error('GitHub confirms that this token cannot push to this repository.');
  let branch=repo.default_branch||'main';const base=`${repositoryPath}/git`;let ref=null;
  try{ref=await request(`${base}/ref/heads/${encodeBranch(branch)}`);}catch(error){if(!/git repository is empty|repository is empty/i.test(error.message))throw error;}
  let remaining=included;let parentSha=null,baseTree=null,replaceDeletes=[];
  if(!ref){
    const first=included[0];progress(4,'Starting the empty repository…');
    const bytes=new Uint8Array(await first.file.arrayBuffer());
    await request(`${repositoryPath}/contents/${encodeRepoPath(first.path)}`,{method:'PUT',body:jsonBody({message:`Initialize ${projectName} with ${first.path}`,content:fileBase64(bytes)})});
    bootstrappedPath=first.path;const updatedRepo=await request(repositoryPath);branch=updatedRepo.default_branch||branch;repo.default_branch=branch;
    ref=await request(`${base}/ref/heads/${encodeBranch(branch)}`);parentSha=ref.object.sha;
    const initialCommit=await request(`${base}/commits/${parentSha}`);baseTree=initialCommit.tree.sha;remaining=included.slice(1);
  }else{
    parentSha=ref.object.sha;const parentCommit=await request(`${base}/commits/${parentSha}`);baseTree=parentCommit.tree.sha;
    if(replaceMode){const currentTree=await request(`${base}/trees/${baseTree}?recursive=1`);if(currentTree.truncated)throw new Error('GitHub truncated this repository tree; replace mode cannot safely determine all files to remove.');const desired=new Set(included.map(item=>item.path));replaceDeletes=(currentTree.tree||[]).filter(item=>item.type==='blob'&&!desired.has(item.path)).map(item=>({path:item.path,mode:item.mode||'100644',type:'blob',sha:null}));}
  }
  progress(7,`Preparing ${included.length} files…`);
  if(remaining.length){
    await mapConcurrent(remaining,2,async item=>{const bytes=new Uint8Array(await item.file.arrayBuffer());const blob=await request(`${base}/blobs`,{method:'POST',body:jsonBody({content:fileBase64(bytes),encoding:'base64'})});return blob.sha;},(done,total)=>progress(8+done/total*76,`Uploading files · ${done} of ${total}`));
    const treeBody={base_tree:baseTree,tree:[...replaceDeletes,...remaining.map(({path,sha})=>({path,mode:'100644',type:'blob',sha}))]};
    progress(88,'Creating a single commit…');const tree=await request(`${base}/trees`,{method:'POST',body:jsonBody(treeBody)});
    const commitMessage=replaceMode?`Replace ${repo.name} with ${projectName} (${included.length} files)`:job.operationLabel==='Selected updates'?`Update selected files in ${repo.name} (${included.length} files)`: `Upload ${projectName} (${included.length} files)`;
    const commit=await request(`${base}/commits`,{method:'POST',body:jsonBody({message:commitMessage,tree:tree.sha,parents:[parentSha]})});
    progress(96,'Updating repository branch…');await request(`${base}/refs/heads/${encodeBranch(branch)}`,{method:'PATCH',body:jsonBody({sha:commit.sha,force:false})});
  }
  progress(100,bootstrappedPath?(remaining.length?'Repository initialized; remaining files committed.':'Empty repository initialized.'):(replaceMode?`Complete · ${replaceDeletes.length} old files removed.`:'Complete · existing files preserved.'));
  job.repoUrl=`${repo.html_url}/tree/${branch.split('/').map(encodeURIComponent).join('/')}`;
  if(state.activeAccountId===job.accountId&&state.selectedRepo?.full_name===repo.full_name&&document.querySelector('[data-page-panel="manager"]').classList.contains('active'))refreshContents();
}
function processUploadQueue(){
  if(state.uploadRunner)return state.uploadRunner;
  state.uploadRunning=true;
  const runner=Promise.resolve().then(async()=>{
    while(true){
      const job=state.uploadJobs.find(item=>item.status==='queued');if(!job)break;
      job.status='running';job.message='Starting…';notifyUploadJobs();
      try{await runUploadJob(job);job.status='complete';job.progress=100;}
      catch(error){job.status='failed';job.error=error?.message||'Unexpected upload error.';job.message='Upload needs attention';}
      notifyUploadJobs();
    }
  }).catch(error=>{
    const orphan=state.uploadJobs.find(item=>item.status==='running');
    if(orphan){orphan.status='failed';orphan.error=error?.message||'The upload worker stopped unexpectedly. Retry this job.';orphan.message='Upload needs attention';}
    console.error('Upload queue worker stopped:',error);
  }).finally(()=>{
    state.uploadRunning=false;state.uploadRunner=null;notifyUploadJobs();
    // A newly queued item must not be stranded if a worker exits unexpectedly.
    if(state.uploadJobs.some(item=>item.status==='queued'))setTimeout(()=>{void processUploadQueue();},0);
  });
  state.uploadRunner=runner;notifyUploadJobs();return runner;
}
function clearCompletedUploadJobs(){state.uploadJobs=state.uploadJobs.filter(job=>job.status==='queued'||job.status==='running');notifyUploadJobs();}
function retryUploadJob(id){const job=state.uploadJobs.find(item=>item.id===id&&item.status==='failed');if(!job)return;job.status='queued';job.progress=0;job.error='';job.message='Waiting in upload queue';notifyUploadJobs();void processUploadQueue();}
window.GHPMUploads={retry:retryUploadJob,clearCompleted:clearCompletedUploadJobs};
window.addEventListener('beforeunload',event=>{if(state.uploadRunning||state.uploadJobs.some(job=>job.status==='queued')||state.editorPath&&editorIsDirty()){event.preventDefault();event.returnValue='';}});

// ---- Repository browser and Git-tree mutations ----
function repoBranchRefPath(repo=state.selectedRepo) { return `${apiRepoPath(repo)}/git/ref/heads/${encodeBranch(getDefaultBranch(repo))}`; }
async function loadRepositoryFiles(repo=state.selectedRepo,epoch=state.accountEpoch) {
  if(!repo)return;
  let ref;
  try { ref=await githubRequest(repoBranchRefPath(repo)); }
  catch(error) {
    if(epoch!==state.accountEpoch)return;
    if(/git repository is empty|repository is empty/i.test(error.message)) { state.files=[]; state.selectedPaths.clear(); state.currentDir=''; return; }
    throw error;
  }
  if(epoch!==state.accountEpoch)return;
  const commit=await githubRequest(`${apiRepoPath(repo)}/git/commits/${ref.object.sha}`);
  if(epoch!==state.accountEpoch)return;
  const tree=await githubRequest(`${apiRepoPath(repo)}/git/trees/${commit.tree.sha}?recursive=1`);
  if(epoch!==state.accountEpoch)return;
  if(tree.truncated) throw new Error('GitHub truncated this repository tree. Browse a smaller repository or use the GitHub website for the full listing.');
  state.files=(tree.tree||[]).filter(item=>item.type==='blob').map(item=>({path:item.path,sha:item.sha,size:item.size||0,mode:item.mode})).sort((a,b)=>a.path.localeCompare(b.path));
  state.selectedPaths.clear(); state.currentDir='';
}

function setManagerMessage(message,type='') { els.managerMessage.textContent=message;els.managerMessage.className=`manager-message ${type}`.trim(); }
async function refreshContents() {
  if(!state.selectedRepo){setManagerMessage('Select a repository to browse its files.');renderFileList();return;}
  if(!state.credentials.token){setManagerMessage('Add GitHub credentials in Settings first.','error');return;}
  const epoch=state.accountEpoch,repo=state.selectedRepo;
  setManagerMessage(`Loading ${repo.full_name}…`);els.refreshContents.disabled=true;clearNotice(els.managerNotice);
  try {await loadRepositoryFiles(repo,epoch);if(epoch!==state.accountEpoch)return;setManagerMessage(`${state.files.length} tracked ${state.files.length===1?'file':'files'} on ${getDefaultBranch(repo)}.`);renderFileList();}
  catch(error){if(epoch!==state.accountEpoch)return;setManagerMessage(error.message,'error');state.files=[];renderFileList();}
  finally{if(epoch===state.accountEpoch){els.refreshContents.disabled=false;updateSelectedRepoUI();}}
}

function directEntries(dir) {
  const prefix=dir?`${dir}/`:'';const folders=new Set();const files=[];
  for(const file of state.files){if(!file.path.startsWith(prefix))continue;const rest=file.path.slice(prefix.length);if(!rest)continue;const slash=rest.indexOf('/');if(slash>=0)folders.add(prefix+rest.slice(0,slash));else files.push(file);}
  return {folders:[...folders].sort((a,b)=>a.localeCompare(b)),files:files.sort((a,b)=>a.path.localeCompare(b.path))};
}
function iconNode(name, extraClass='') {const icon=document.createElement('span');icon.className=`io-icon io-${name} ${extraClass}`.trim();icon.setAttribute('aria-hidden','true');return icon;}
function makeButton(label,className,handler,title='',iconName='') {const b=document.createElement('button');b.type='button';b.className=className;if(iconName)b.append(iconNode(iconName));b.append(document.createTextNode(label));if(title)b.title=title;b.setAttribute('aria-label',title||label);b.addEventListener('click',handler);return b;}
function renderBreadcrumbs() {
  els.breadcrumbs.replaceChildren();const segments=state.currentDir?state.currentDir.split('/'):[];
  const root=makeButton(state.selectedRepo?.name||'Repository','crumb',()=>{state.currentDir='';renderFileList();});els.breadcrumbs.append(root);
  let path='';segments.forEach((part,index)=>{const sep=document.createElement('span');sep.className='crumb-sep';sep.textContent='/';els.breadcrumbs.append(sep);path+=(path?'/':'')+part;const target=path;els.breadcrumbs.append(makeButton(part,'crumb',()=>{state.currentDir=target;renderFileList();}));});
}
function formatSize(size) {if(!size)return '—';if(size<1024)return `${size} B`;if(size<1024*1024)return `${(size/1024).toFixed(1)} KB`;return `${(size/1024/1024).toFixed(1)} MB`;}
function renderFileList() {
  els.fileList.replaceChildren();renderBreadcrumbs();
  let {folders,files}=directEntries(state.currentDir);
  const query=(els.fileSearch?.value||'').trim().toLowerCase();const typeFilter=els.fileTypeFilter?.value||'all';
  const kind=file=>{const ext=file.path.split('.').pop().toLowerCase();if(/^(js|jsx|ts|tsx|mjs|cjs|py|java|c|h|cpp|go|rs|php|rb|swift|kt|vue|svelte)$/.test(ext))return'code';if(/^(txt|md|mdx|json|jsonc|yml|yaml|toml|xml|csv|log|ini|env|sql|sh|bash)$/.test(ext))return'text';if(/^(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/.test(ext))return'image';return'other';};
  if(query){folders=[];files=state.files.filter(file=>file.path.toLowerCase().includes(query));}
  if(typeFilter!=='all'){folders=[];files=files.filter(file=>kind(file)===typeFilter);}
  const sort=els.fileSort?.value||'name-asc';files.sort((a,b)=>sort==='name-desc'?b.path.localeCompare(a.path):sort==='size-desc'?(b.size-a.size)||a.path.localeCompare(b.path):sort==='size-asc'?(a.size-b.size)||a.path.localeCompare(b.path):sort==='type'?a.path.split('.').pop().localeCompare(b.path.split('.').pop())||a.path.localeCompare(b.path):a.path.localeCompare(b.path));
  const visibleCount=folders.length+files.length;
  els.visibleCount.textContent=`${visibleCount} item${visibleCount===1?'':'s'}`;
  els.emptyState.hidden=visibleCount!==0;
  els.selectVisible.checked=files.length>0&&files.every(file=>state.selectedPaths.has(file.path));
  els.selectVisible.indeterminate=files.some(file=>state.selectedPaths.has(file.path))&&!els.selectVisible.checked;
  for(const folderPath of folders){
    const row=document.createElement('div');row.className='file-row folder-row';
    const item=document.createElement('div');item.className='file-item';const glyph=document.createElement('span');glyph.className='file-symbol';glyph.append(iconNode('folder'));item.append(glyph);
    const name=makeButton(folderPath.split('/').pop(),'file-name-button',()=>{state.currentDir=folderPath;renderFileList();});item.append(name);
    const size=document.createElement('span');size.className='file-size';size.textContent='Folder';
    const actions=document.createElement('div');actions.className='file-actions';actions.append(makeButton('Delete folder','text-action danger',()=>deleteFolder(folderPath),`Delete ${folderPath}`,'trash'));
    row.append(item,size,actions);els.fileList.append(row);
  }
  for(const file of files){
    const row=document.createElement('div');row.className='file-row';
    const item=document.createElement('div');item.className='file-item';const check=document.createElement('input');check.type='checkbox';check.checked=state.selectedPaths.has(file.path);check.setAttribute('aria-label',`Select ${file.path}`);check.addEventListener('change',()=>{if(check.checked)state.selectedPaths.add(file.path);else state.selectedPaths.delete(file.path);updateSelectedRepoUI();updateSelectedCount();renderSelectAllState(files);});
    const glyph=document.createElement('span');glyph.className='file-symbol';glyph.append(iconNode('code'));item.append(check,glyph);
    item.append(makeButton(file.path.split('/').pop(),'file-name-button',()=>previewFile(file),`Preview ${file.path}`));
    const size=document.createElement('span');size.className='file-size';size.textContent=formatSize(file.size);
    const actions=document.createElement('div');actions.className='file-actions';actions.append(makeButton('Edit','text-action',()=>previewFile(file),`Edit ${file.path}`,'edit-pencil'),makeButton('Replace','text-action',()=>pickReplacement(file),`Replace contents of ${file.path}`,'refresh'),makeButton('Move / rename','text-action',()=>moveFile(file),`Move or rename ${file.path}`,'arrow-right'),makeButton('Delete','text-action danger',()=>deletePaths([file.path],`Delete “${file.path}”?`),'Delete file','trash'));
    row.append(item,size,actions);els.fileList.append(row);
  }
  updateSelectedCount();updateSelectedRepoUI();
}
function stageManagerFiles(fileList,preserveTree){
  const picked=Array.from(fileList||[]);if(!picked.length)return;
  if(!state.selectedRepo)return showNotice(els.managerNotice,'Select a repository before staging files.','error');
  if(!canWrite())return showNotice(els.managerNotice,'This token has read-only access; choose a repository with write access.','error');
  if(state.managerUploadRows.length&&state.managerUploadRepoName!==state.selectedRepo.full_name){state.managerUploadRows=[];state.managerUploadTargetDir='';}
  if(!state.managerUploadRows.length){state.managerUploadTargetDir=state.currentDir;state.managerUploadRepoName=state.selectedRepo.full_name;}
  const base=state.managerUploadTargetDir;const staged=new Map(state.managerUploadRows.map(row=>[row.path,row]));let ignoredGit=0;const invalid=[];
  for(const file of picked){
    const raw=(preserveTree?(file.webkitRelativePath||file.name):file.name).split(String.fromCharCode(92)).join('/').replace(/^\.\//,'');const parts=raw.split('/').filter(Boolean);const relative=preserveTree&&parts.length>1?parts.slice(1).join('/'):parts.join('/');
    if(!relative)continue;const candidate=[base,relative].filter(Boolean).join('/');
    if(isGitMetadataPath(candidate)){ignoredGit++;continue;}
    const normalized=normalizeGitTreePath(candidate);if(normalized.error){invalid.push(`${candidate} (${normalized.error})`);continue;}
    const path=normalized.path;const remote=state.files.some(item=>item.path===path);const prior=staged.get(path);
    staged.set(path,{file,path,status:remote?'replace':'new',checked:file.size<=MAX_FILE_BYTES,tooLarge:file.size>MAX_FILE_BYTES});
    if(prior&&prior.checked)staged.get(path).checked=file.size<=MAX_FILE_BYTES;
  }
  state.managerUploadRows=[...staged.values()].sort((a,b)=>a.path.localeCompare(b.path));renderManagerUploadReview();
  if(invalid.length)showNotice(els.managerNotice,`Skipped invalid paths: ${invalid.slice(0,3).join('; ')}${invalid.length>3?` and ${invalid.length-3} more`:''}.`,'error');
  else if(ignoredGit)showNotice(els.managerNotice,`Ignored ${ignoredGit} .git metadata item${ignoredGit===1?'':'s'}; GitHub repository metadata must not be uploaded as project files.`,'info');
}
function renderManagerUploadReview(){
  const rows=state.managerUploadRows;els.managerUploadPanel.hidden=!rows.length;els.managerUploadTarget.textContent=state.managerUploadTargetDir?`/${state.managerUploadTargetDir}/`:'Repository root';
  const replace=rows.filter(row=>row.status==='replace').length,newFiles=rows.length-replace,tooLarge=rows.filter(row=>row.tooLarge).length,selected=rows.filter(row=>row.checked&&!row.tooLarge).length;
  els.managerUploadSummary.textContent=`${rows.length} staged · ${newFiles} new · ${replace} will replace matching paths${tooLarge?` · ${tooLarge} exceed the 95 MB per-file limit`:''}. Existing unrelated repository files stay untouched.`;
  els.managerUploadCount.textContent=`${selected} of ${rows.length} selected`;
  els.managerUploadSelectAll.checked=rows.length>0&&rows.every(row=>row.checked&&!row.tooLarge);els.managerUploadSelectAll.indeterminate=rows.some(row=>row.checked)&&!els.managerUploadSelectAll.checked;
  els.queueManagerUploads.disabled=!selected||!canWrite()||state.managerUploadRepoName!==state.selectedRepo?.full_name;
  els.managerUploadList.replaceChildren();const fragment=document.createDocumentFragment();
  rows.forEach((row,index)=>{const item=document.createElement('div');item.className=`manager-upload-row${row.tooLarge?' is-too-large':''}`;const check=document.createElement('input');check.type='checkbox';check.checked=row.checked;check.disabled=row.tooLarge;check.dataset.managerUploadIndex=String(index);check.setAttribute('aria-label',`Select ${row.path}`);const path=document.createElement('code');path.textContent=row.path;path.title=row.path;const meta=document.createElement('span');meta.className=`manager-upload-badge ${row.tooLarge?'badge-too-large':row.status==='replace'?'badge-replace':'badge-new'}`;meta.textContent=row.tooLarge?'Over 95 MB':row.status==='replace'?'Replace':'New';const size=document.createElement('small');size.textContent=formatSize(row.file.size);const remove=makeButton('Remove','text-action danger',()=>{state.managerUploadRows.splice(index,1);renderManagerUploadReview();},`Remove ${row.path} from staged upload`,'trash');item.append(check,path,meta,size,remove);fragment.append(item);});
  els.managerUploadList.append(fragment);
}
function clearManagerUploadStage(){state.managerUploadRows=[];state.managerUploadTargetDir='';state.managerUploadRepoName='';renderManagerUploadReview();}
function queueManagerUpload(){
  const rows=state.managerUploadRows.filter(row=>row.checked);if(!rows.length)return showNotice(els.managerNotice,'Select at least one staged file.','error');
  if(state.managerUploadRepoName!==state.selectedRepo?.full_name)return showNotice(els.managerNotice,'Repository changed. Clear and stage these files again for the selected repository.','error');
  if(!canWrite())return showNotice(els.managerNotice,'This token cannot write to the selected repository.','error');
  const tooLarge=rows.find(row=>row.file.size>MAX_FILE_BYTES);if(tooLarge)return showNotice(els.managerNotice,`“${tooLarge.path}” exceeds the 95 MB per-file limit.`,'error');
  const overwrite=rows.filter(row=>row.status==='replace').length;const destination=state.managerUploadTargetDir?`/${state.managerUploadTargetDir}/`:'repository root';
  if(!window.confirm(`Queue ${rows.length} file${rows.length===1?'':'s'} into ${destination}? ${overwrite} existing path${overwrite===1?' will':'s will'} be replaced; unrelated repository files will be kept.`))return;
  const priorCount=state.uploadJobs.length;enqueueUploadEntries(rows.map(row=>({file:row.file,path:row.path})),`Files → ${destination}`,false,{operationLabel:'Files/folder upload',noticeElement:els.managerNotice});
  if(state.uploadJobs.length>priorCount)clearManagerUploadStage();
}

function renderSelectAllState(files=directEntries(state.currentDir).files){els.selectVisible.checked=files.length>0&&files.every(file=>state.selectedPaths.has(file.path));els.selectVisible.indeterminate=files.some(file=>state.selectedPaths.has(file.path))&&!els.selectVisible.checked;}
function updateSelectedCount(){els.selectedCount.textContent=state.selectedPaths.size?`(${state.selectedPaths.size})`:'';els.deleteSelected.disabled=!canWrite()||state.selectedPaths.size===0||state.busy;}
async function ensureCodeEditor(){if(window.GHPMCodeEditor)return window.GHPMCodeEditor;const {mountCodeEditor}=await import('./src/code-editor.js');const mount=document.getElementById('codeEditorMount');if(!mount)throw new Error('The code editor could not be mounted.');window.GHPMCodeEditor=mountCodeEditor(mount);return window.GHPMCodeEditor;}
async function setEditorDocument(text,path,markClean=true){
  const value=text||'';els.previewContent.value=value;
  if(window.GHPMCodeEditor){const normalized=await window.GHPMCodeEditor.setDocument(value,path,markClean);if(markClean&&normalized!==undefined)state.editorOriginalContent=normalized;return normalized;}
  else{state.editorOriginalContent=markClean?value:state.editorOriginalContent;els.editorLanguage.textContent='Plain text';return value;}
}
function editorIsDirty(){return window.GHPMCodeEditor?window.GHPMCodeEditor.isDirty():els.previewContent.value!==state.editorOriginalContent;}
async function previewFile(file) {
  if(state.editorPath&&editorIsDirty()&&!window.confirm(`Discard unsaved changes to “${state.editorPath}”?`))return;
  const loadId=++state.editorLoadSequence;els.filePreviewPanel.hidden=false;els.previewTitle.textContent=file.path;els.editorStatus.textContent='Loading file from GitHub…';els.saveFileEdit.disabled=true;
  state.editorPath=file.path;state.editorSha=file.sha;state.editorMode=file.mode||'100644';state.editorOriginalContent='';
  try{
    await ensureCodeEditor();if(loadId!==state.editorLoadSequence)return;await setEditorDocument('',file.path,true);if(loadId!==state.editorLoadSequence)return;
    if(file.size>MAX_EDIT_FILE_BYTES){els.editorStatus.textContent='Editor limit is 10 MB per file. Use Replace to upload a new version, or edit this file in a local IDE.';return;}
    let data;
    if(file.size>1024*1024)data=await githubRequest(`${apiRepoPath()}/git/blobs/${file.sha}`);
    else data=await githubRequest(`${apiRepoPath()}/contents/${encodeRepoPath(file.path)}?ref=${encodeURIComponent(getDefaultBranch())}`);
    if(loadId!==state.editorLoadSequence)return;
    if(data.encoding!=='base64'||data.content==null){els.editorStatus.textContent='GitHub did not return text contents for this file. Use Replace for binary files.';els.saveFileEdit.disabled=true;return;}
    const binary=atob(data.content.replace(/\s/g,''));const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);state.editorOriginalContent=text;await setEditorDocument(text,file.path,true);
    els.saveFileEdit.disabled=!canWrite()||!text.length&&file.size>0;
    if(file.size===0)els.saveFileEdit.disabled=!canWrite();
    els.editorStatus.textContent=`Loaded ${formatSize(file.size)} · edits are kept here until you save a GitHub commit.`;
  }catch(error){if(loadId!==state.editorLoadSequence)return;await setEditorDocument('',file.path,true).catch(()=>{});els.editorStatus.textContent=/decode|encoded|character/i.test(error.message)?'This is a binary or non-UTF-8 file. Use Replace to upload a new version.':error.message;els.saveFileEdit.disabled=true;}
}
async function saveEditedFile() {
  if(!state.editorPath||!canWrite())return;if(!guardRepoMutation())return;
  const path=state.editorPath;const text=window.GHPMCodeEditor?.getValue()??els.previewContent.value;
  if(text===state.editorOriginalContent){els.saveFileEdit.disabled=true;return;}
  const bytes=new TextEncoder().encode(text);if(bytes.length>MAX_EDIT_FILE_BYTES){els.editorStatus.textContent='The edited file exceeds the 10 MB editor limit. Save a smaller version or use Replace with a file under the upload limit.';els.saveFileEdit.disabled=true;return;}
  els.saveFileEdit.disabled=true;els.editorStatus.textContent='Saving a Git commit…';setBusy(true);
  try{
    const blob=await githubRequest(`${apiRepoPath()}/git/blobs`,{method:'POST',body:jsonBody({content:fileBase64(bytes),encoding:'base64'})});
    await makeCommit([{path,mode:state.editorMode||'100644',type:'blob',sha:blob.sha}],`Edit ${path}`);
    state.editorOriginalContent=text;window.GHPMCodeEditor?.markClean(text);
    els.editorStatus.textContent='Saved as a GitHub commit.';showNotice(els.managerNotice,`Saved changes to ${path}.`,'success');await refreshContents();
    state.editorSha=state.files.find(item=>item.path===path)?.sha||blob.sha;
  }catch(error){els.editorStatus.textContent=error.message;showNotice(els.managerNotice,error.message,'error');}
  finally{setBusy(false);if(window.GHPMCodeEditor)els.saveFileEdit.disabled=!canWrite()||!editorIsDirty();else els.saveFileEdit.disabled=!canWrite()||els.previewContent.value===state.editorOriginalContent;}
}

async function createFile() {
  if(!canWrite())return showNotice(els.managerNotice,'Select a repository with write access first.','error');if(!guardRepoMutation())return;
  const path=window.prompt('New file path (for example, docs/notes.md):');if(path===null)return;
  const clean=path.trim().replace(/^\/+/, '');if(!clean||clean.split('/').some(part=>!part||part==='.'||part==='..'))return showNotice(els.managerNotice,'Enter a valid relative file path.','error');
  if(state.files.some(file=>file.path===clean)&&!window.confirm(`“${clean}” already exists. Replace its current contents?`))return;
  const content=window.prompt('Enter the new file content:','');if(content===null)return;
  try{
    const branch=getDefaultBranch();let ref;
    try{ref=await githubRequest(repoBranchRefPath());}catch(error){if(!/git repository is empty|repository is empty/i.test(error.message))throw error;}
    if(!ref){await githubRequest(`${apiRepoPath()}/contents/${encodeRepoPath(clean)}`,{method:'PUT',body:jsonBody({message:`Create ${clean}`,content:fileBase64(new TextEncoder().encode(content))})});}
    else{const blob=await githubRequest(`${apiRepoPath()}/git/blobs`,{method:'POST',body:jsonBody({content:fileBase64(new TextEncoder().encode(content)),encoding:'base64'})});await makeCommit([{path:clean,mode:'100644',type:'blob',sha:blob.sha}],`Create ${clean}`);}
    showNotice(els.managerNotice,`Created ${clean}.`,'success');await refreshContents();
  }catch(error){showNotice(els.managerNotice,error.message,'error');}
}
async function pickReplacement(file){if(!canWrite())return showNotice(els.managerNotice,'Select a repository with write access before replacing files.','error');if(!guardRepoMutation())return;if(state.editorPath===file.path&&editorIsDirty()){if(!window.confirm(`Discard unsaved editor changes before replacing “${file.path}”?`))return;await setEditorDocument(state.editorOriginalContent,file.path,true);}state.replacementTargetPath=file.path;els.replaceFileInput.value='';els.replaceFileInput.click();}
async function uploadReplacement(file){
  const path=state.replacementTargetPath;state.replacementTargetPath=null;if(!path||!file)return;
  if(file.size>MAX_FILE_BYTES)return showNotice(els.managerNotice,`Replacement exceeds the 95 MB per-file limit.`, 'error');
  if(!window.confirm(`Replace “${path}” in ${state.selectedRepo.full_name} with “${file.name}”? This creates a GitHub commit.`))return;
  setBusy(true);setManagerMessage(`Replacing ${path}…`);
  try{const bytes=new Uint8Array(await file.arrayBuffer());const blob=await githubRequest(`${apiRepoPath()}/git/blobs`,{method:'POST',body:jsonBody({content:fileBase64(bytes),encoding:'base64'})});const mode=state.files.find(item=>item.path===path)?.mode||'100644';await makeCommit([{path,mode,type:'blob',sha:blob.sha}],`Replace ${path}`);showNotice(els.managerNotice,`Replaced ${path}.`,'success');await refreshContents();if(state.editorPath===path){const updated=state.files.find(item=>item.path===path);if(updated)await previewFile(updated);}}
  catch(error){showNotice(els.managerNotice,error.message,'error');}
  finally{setBusy(false);updateSelectedRepoUI();}
}
async function createFolder(){
  if(!canWrite())return showNotice(els.managerNotice,'Select a repository with write access first.','error');if(!guardRepoMutation())return;
  const entered=window.prompt('Folder path to create (for example, docs/guides):',state.currentDir?`${state.currentDir}/`: '');if(entered===null)return;
  const clean=entered.trim().replace(/^\/+|\/+$/g,'');if(!clean||clean.split('/').some(part=>!part||part==='.'||part==='..'))return showNotice(els.managerNotice,'Enter a valid relative folder path without . or .. segments.','error');
  const placeholder=`${clean}/.gitkeep`;if(state.files.some(file=>file.path.startsWith(`${clean}/`)))return showNotice(els.managerNotice,'That folder already exists.','info');
  setBusy(true);setManagerMessage(`Creating ${clean}…`);
  try{
    let ref;try{ref=await githubRequest(repoBranchRefPath());}catch(error){if(!/git repository is empty|repository is empty/i.test(error.message))throw error;}
    if(!ref)await githubRequest(`${apiRepoPath()}/contents/${encodeRepoPath(placeholder)}`,{method:'PUT',body:jsonBody({message:`Create folder ${clean}`,content:''})});
    else{const blob=await githubRequest(`${apiRepoPath()}/git/blobs`,{method:'POST',body:jsonBody({content:'',encoding:'utf-8'})});await makeCommit([{path:placeholder,mode:'100644',type:'blob',sha:blob.sha}],`Create folder ${clean}`);}
    showNotice(els.managerNotice,`Created ${clean} with a .gitkeep placeholder so GitHub tracks it.`,'success');await refreshContents();
  }catch(error){showNotice(els.managerNotice,error.message,'error');}
  finally{setBusy(false);updateSelectedRepoUI();}
}

async function refreshHistory() {
  if(!state.selectedRepo){els.historySummary.textContent='Select a repository to load its history.';els.historyList.replaceChildren();return;}
  els.historySummary.textContent=`Loading recent commits for ${state.selectedRepo.full_name}…`;els.historyList.replaceChildren();els.historyEmpty.hidden=true;
  try{
    const commits=await githubRequest(`${apiRepoPath()}/commits?per_page=50`);
    els.historySummary.textContent=`${commits.length} recent commit${commits.length===1?'':'s'} · ${state.selectedRepo.full_name}`;
    els.historyEmpty.hidden=commits.length!==0;
    for(const item of commits){
      const card=document.createElement('article');card.className='history-item';
      const icon=document.createElement('span');icon.className='history-icon';icon.append(iconNode('git-branch'));
      const info=document.createElement('div');info.className='history-info';
      const title=document.createElement('strong');title.textContent=(item.commit.message||'Repository update').split('\n')[0];
      const meta=document.createElement('span');const who=item.commit.author?.name||item.author?.login||'GitHub user';const when=item.commit.author?.date?new Date(item.commit.author.date).toLocaleString():'Date unavailable';meta.textContent=`${who} · ${when}`;
      const sha=document.createElement('code');sha.textContent=item.sha.slice(0,7);
      const link=document.createElement('a');link.href=item.html_url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='View commit ↗';
      info.append(title,meta);card.append(icon,info,sha,link);els.historyList.append(card);
    }
  }catch(error){
    if(/git repository is empty|repository is empty/i.test(error.message)){els.historySummary.textContent=`No commits yet · ${state.selectedRepo.full_name}`;els.historyEmpty.hidden=false;}
    else els.historySummary.textContent=error.message;
  }
}

async function makeCommit(changes,message) {
  const repo=state.selectedRepo;if(!repo)throw new Error('Select a repository first.');if(!canWrite(repo))throw new Error('This token has read-only access to the selected repository.');
  const base=apiRepoPath(repo);const branch=getDefaultBranch(repo);const ref=await githubRequest(`${base}/git/ref/heads/${encodeBranch(branch)}`);const parentSha=ref.object.sha;
  const parent=await githubRequest(`${base}/git/commits/${parentSha}`);
  const tree=await githubRequest(`${base}/git/trees`,{method:'POST',body:jsonBody({base_tree:parent.tree.sha,tree:changes})});
  const commit=await githubRequest(`${base}/git/commits`,{method:'POST',body:jsonBody({message,tree:tree.sha,parents:[parentSha]})});
  await githubRequest(`${base}/git/refs/heads/${encodeBranch(branch)}`,{method:'PATCH',body:jsonBody({sha:commit.sha,force:false})});
}
async function runMutation(paths,changes,message,confirmText) {
  if(!paths.length)return;
  if(!canWrite())return showNotice(els.managerNotice,'This token cannot write to the selected repository.','error');if(!guardRepoMutation())return;
  if(!window.confirm(confirmText))return;
  setBusy(true);showNotice(els.managerNotice,'Committing repository change…','info');
  try{await makeCommit(changes,message);showNotice(els.managerNotice,`Completed: ${message}`,'success');await refreshContents();}
  catch(error){showNotice(els.managerNotice,error.message,'error');}
  finally{setBusy(false);updateSelectedRepoUI();}
}
function deletePaths(paths,confirmText) {
  const unique=[...new Set(paths)];const changes=unique.map(path=>({path,mode:'100644',type:'blob',sha:null}));
  return runMutation(unique,changes,`Delete ${unique.length} ${unique.length===1?'file':'files'}`,confirmText);
}
function deleteFolder(folderPath) {
  const paths=state.files.filter(file=>file.path.startsWith(`${folderPath}/`)).map(file=>file.path);
  if(!paths.length)return showNotice(els.managerNotice,'Folder contains no tracked files.','info');
  return deletePaths(paths,`Delete folder “${folderPath}” and all ${paths.length} tracked files inside it? This creates a repository commit.`);
}
function moveFile(file) {
  const destination=window.prompt('Enter the new repository path (folders allowed):',file.path);
  if(destination===null)return;const newPath=destination.trim().replace(/^\/+/, '');
  if(!newPath||newPath.split('/').some(part=>!part||part==='.'||part==='..'))return showNotice(els.managerNotice,'Enter a valid relative repository path without . or .. segments.','error');
  if(newPath===file.path)return;
  const collision=state.files.find(item=>item.path===newPath);
  const confirmed=collision?window.confirm(`“${newPath}” already exists. Replace it with “${file.path}” and move the original there?`):true;
  if(!confirmed)return;
  const changes=[{path:newPath,mode:file.mode||'100644',type:'blob',sha:file.sha},{path:file.path,mode:file.mode||'100644',type:'blob',sha:null}];
  return runMutation([file.path],changes,`Move ${file.path} to ${newPath}`,`Move / rename “${file.path}” to “${newPath}”? This creates a repository commit.`);
}
async function deleteAllContents() {
  if(!state.files.length)return showNotice(els.managerNotice,'Repository has no tracked files.','info');
  if(state.files.length>MAX_TREE_ENTRIES)return showNotice(els.managerNotice,'This repository exceeds the 100,000-entry Git tree limit; delete in smaller batches.','error');
  const paths=state.files.map(file=>file.path);const changes=state.files.map(file=>({path:file.path,mode:file.mode||'100644',type:'blob',sha:null}));
  return runMutation(paths,changes,`Delete all ${paths.length} repository files`,`Delete ALL ${paths.length} tracked files from ${state.selectedRepo.full_name}? This creates a commit and removes the project contents from the current branch.`);
}

// ---- Settings and optional file assistance ----
function fillSettingsForm() {
  els.settingsUsername.value=state.credentials.username||'';
  els.settingsToken.value=state.credentials.token||'';
  els.settingsOpenai.value=state.credentials.openaiKey||'';
  els.saveSettings.textContent=state.addingAccount?'Connect account':(state.credentials.token?'Update settings':'Save settings');
  setSettingsStatus(state.addingAccount?'Add another GitHub account. Existing accounts will stay saved.':(state.credentials.token?'Credentials are encrypted in this browser vault.':'Add GitHub credentials and save them to the encrypted vault.'));
}
async function saveSettings(event) {
  event.preventDefault();
  const username=els.settingsUsername.value.trim();const token=els.settingsToken.value.trim();const openaiKey=els.settingsOpenai.value.trim();
  if(!username||!token)return setSettingsStatus('GitHub username and token are required.','error');
  const previous=state.credentials;const next={...previous,username,token,openaiKey};state.credentials=next;
  try{const user=await getUser();if(user.login.toLowerCase()!==username.toLowerCase())throw new Error(`This token belongs to “${user.login}”, not “${username}”.`);await saveEncryptedSettings(next);setSettingsStatus('Settings encrypted and saved in this browser.','success');els.saveSettings.textContent='Update settings';await refreshRepositories();}
  catch(error){state.credentials=previous;setSettingsStatus(error.message,'error');}
}
async function testConnection() {
  const enteredToken=els.settingsToken.value.trim()||state.credentials.token;const enteredUsername=els.settingsUsername.value.trim()||state.credentials.username;
  if(!enteredToken||!enteredUsername)return setSettingsStatus('Enter a GitHub username and token first.','error');
  const previous=state.credentials;state.credentials={...previous,username:enteredUsername,token:enteredToken};
  els.testConnection.disabled=true;setBusy(true);setSettingsStatus('Testing GitHub connection…');
  try{const me=await getUser();if(me.login.toLowerCase()!==enteredUsername.toLowerCase())throw new Error(`Token belongs to “${me.login}”, not “${enteredUsername}”.`);const repos=await fetchAllRepositories();setSettingsStatus(`Connected as ${me.login}. Found ${repos.length} accessible repositories.`,'success');}
  catch(error){setSettingsStatus(error.message,'error');}
  finally{state.credentials=previous;els.testConnection.disabled=false;setBusy(false);}
}
async function clearCredentials() {
  if(!state.activeAccountId)return setSettingsStatus('There is no saved active account to remove.','error');
  const name=state.credentials.username||'this account';if(!window.confirm(`Remove ${name} and its saved token from this encrypted browser vault? Other accounts will remain.`))return;
  state.accountEpoch++;state.accounts=state.accounts.filter(a=>a.id!==state.activeAccountId);state.activeAccountId=state.accounts[0]?.id||null;state.credentials={...(state.accounts.find(a=>a.id===state.activeAccountId)||{username:'',token:'',openaiKey:'',selectedRepo:''})};state.repos=[];state.selectedRepo=null;state.files=[];state.selectedPaths.clear();
  try{await persistVaultPayload({schemaVersion:2,accounts:state.accounts,activeAccountId:state.activeAccountId});fillSettingsForm();notifyAccounts();setSettingsStatus(name+' removed from this browser vault.','success');if(state.credentials.token){goPage('home');await refreshRepositories();}else{renderRepoOptions('Add a GitHub account in Settings');els.connectionBadge.classList.add('offline');els.connectionBadge.querySelector('span').textContent='Setup needed';}}
  catch(error){setSettingsStatus(error.message,'error');}
}

async function suggestExclusions() {
  if(!state.credentials.openaiKey)return showNotice(els.uploadNotice,'Add an OpenAI API key in Settings to get exclusion suggestions. Upload works without it.','error');
  if(!selectedSourceCount())return showNotice(els.uploadNotice,'Select a project folder first so suggestions are based on its file list.','error');
  els.suggestButton.disabled=true;const old=els.suggestButton.textContent;els.suggestButton.textContent='Reviewing…';
  const paths=selectedPathsForSuggestions().slice(0,1500);
  try{
    const response=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${state.credentials.openaiKey}`},body:JSON.stringify({model:'gpt-4.1-mini',instructions:'You are a file housekeeping helper, not a chatbot. Suggest only clearly unnecessary generated/dependency/cache/secret paths that exist in this list. Return only newline-separated exact path or basename patterns, no bullets or explanations. Never suggest excluding source files, configs, or assets required to run/build. If none, return NONE.',input:paths.join('\n')})});
    const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error?.message||`OpenAI returned HTTP ${response.status}.`);
    const text=data.output_text||(data.output||[]).flatMap(x=>x.content||[]).map(x=>x.text||'').join('\n');
    const candidates=text.split(/\r?\n/).map(x=>x.trim().replace(/^[-*•\s]+/,'')).filter(x=>x&&x.toUpperCase()!=='NONE');
    const valid=candidates.filter(c=>paths.some(p=>p===c||p.split('/').includes(c)||(c.includes('*')&&globRegex(c).test(p))));
    const current=els.excludePatterns.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);const fresh=valid.filter(x=>!current.includes(x));
    if(!fresh.length)showNotice(els.uploadNotice,'No additional exclusions suggested. Review the current list before uploading.','info');
    else{els.excludePatterns.value=[...current,...fresh].join('\n');updateLocalSelection();showNotice(els.uploadNotice,`Added ${fresh.length} suggestion${fresh.length===1?'':'s'} to the exclusion list. Review before upload.`,'success');}
  }catch(error){showNotice(els.uploadNotice,`Could not get suggestions: ${error.message}`,'error');}
  finally{els.suggestButton.disabled=false;els.suggestButton.textContent=old;}
}

// ---- UI events ----
els.loginForm.addEventListener('submit',submitVaultForm);
els.logoutButton.addEventListener('click',signOut);
document.querySelectorAll('.nav-link').forEach(button=>button.addEventListener('click',()=>goPage(button.dataset.page)));
document.querySelectorAll('[data-page-link]').forEach(link=>link.addEventListener('click',event=>{event.preventDefault();goPage(link.dataset.pageLink);}));
els.settingsForm.addEventListener('submit',saveSettings);els.testConnection.addEventListener('click',testConnection);els.clearCredentials.addEventListener('click',clearCredentials);
document.querySelectorAll('[data-toggle-secret]').forEach(button=>button.addEventListener('click',()=>{const input=document.getElementById(button.dataset.toggleSecret);const show=input.type==='password';input.type=show?'text':'password';button.replaceChildren(iconNode(show?'eye-closed':'eye'),document.createTextNode(show?' Hide':' Show'));}));
[els.repoSearch,els.repoSearchUpload].filter(Boolean).forEach(input=>input.addEventListener('input',()=>{
  [els.repoSearch,els.repoSearchUpload].filter(Boolean).forEach(other=>{if(other!==input)other.value=input.value;});
  renderRepoOptions(state.repos.length?'Select a repository…':'Set up GitHub credentials in Settings');
}));
els.refreshRepos.addEventListener('click',()=>refreshRepositories());
document.querySelectorAll('[data-refresh-repos]').forEach(button=>button.addEventListener('click',()=>refreshRepositories()));
document.querySelectorAll('[data-go]').forEach(button=>button.addEventListener('click',()=>{if(button.dataset.replace==='true'){const radio=document.querySelector('input[name=uploadMode][value=replace]');if(radio)radio.checked=true;}goPage(button.dataset.go);}));
[els.repoSelect,els.repoSelectUpload].filter(Boolean).forEach(select=>select.addEventListener('change',()=>{
  const nextRepo=state.repos.find(repo=>repo.full_name===select.value)||null;
  if(state.editorPath&&editorIsDirty()&&state.selectedRepo?.full_name!==nextRepo?.full_name&&!window.confirm(`Discard unsaved changes to “${state.editorPath}” before switching repositories?`)){[els.repoSelect,els.repoSelectUpload].filter(Boolean).forEach(item=>item.value=state.selectedRepo?.full_name||'');return;}
  state.selectedRepo=nextRepo;clearManagerUploadStage();
  state.credentials.selectedRepo=state.selectedRepo?.full_name||'';state.files=[];state.currentDir='';state.selectedPaths.clear();state.reviewRows=[];state.reviewedRepoName='';els.changeReviewPanel.hidden=true;els.filePreviewPanel.hidden=true;state.editorPath=null;state.editorSha=null;state.editorOriginalContent='';state.editorLoadSequence++;
  updateSelectedRepoUI();if(state.selectedRepo&&document.querySelector('[data-page-panel="manager"]').classList.contains('active'))refreshContents();
  if(state.selectedRepo&&document.querySelector('[data-page-panel="history"]').classList.contains('active'))refreshHistory();
  if(state.selectedRepo&&state.key)saveEncryptedSettings(state.credentials).catch(()=>{});
}));
els.reviewChangesButton.addEventListener('click',reviewFileChanges);
els.changeReviewSearch.addEventListener('input',renderChangeReview);
els.changeReviewList.addEventListener('change',event=>{const input=event.target.closest('[data-review-path]');if(!input)return;const row=state.reviewRows.find(item=>item.path===input.dataset.reviewPath);if(row)row.checked=input.checked;renderChangeReview();});
els.selectChangedFiles.addEventListener('click',()=>{state.reviewRows.forEach(row=>row.checked=row.status==='new'||row.status==='changed');renderChangeReview();});
els.selectAllReviewFiles.addEventListener('click',()=>{state.reviewRows.forEach(row=>row.checked=row.status!=='too-large');renderChangeReview();});
els.clearReviewSelection.addEventListener('click',()=>{state.reviewRows.forEach(row=>row.checked=false);renderChangeReview();});
els.queueSelectedFiles.addEventListener('click',queueReviewedFiles);
els.closeChangeReview.addEventListener('click',()=>{els.changeReviewPanel.hidden=true;});
els.chooseFolder.addEventListener('click',()=>els.folderInput.click());
els.folderInput.addEventListener('change',()=>{
  selectedLocalFiles=Array.from(els.folderInput.files||[]);const path=selectedLocalFiles[0]?.webkitRelativePath||'';selectedProjectName=selectedLocalFiles.length?(path.split('/')[0]||'project'):'';
  els.folderName.textContent=selectedLocalFiles.length?(selectedProjectName||'Selected folder'):'Select a project folder';els.folderHelp.textContent='Folder structure is preserved; nested paths are kept.';els.folderInput.value='';
  clearNotice(els.uploadNotice);els.uploadProgress.hidden=true;els.repoLink.hidden=true;updateLocalSelection();
});
els.excludePatterns.addEventListener('input',()=>{state.reviewRows=[];state.reviewedRepoName='';els.changeReviewPanel.hidden=true;updateLocalSelection();});els.uploadForm.addEventListener('submit',enqueueUpload);document.getElementById('suggestButton').addEventListener('click',suggestExclusions);
els.refreshContents.addEventListener('click',refreshContents);
els.refreshHistory.addEventListener('click',refreshHistory);
[els.fileSearch,els.fileTypeFilter,els.fileSort].filter(Boolean).forEach(control=>control.addEventListener(control===els.fileSearch?'input':'change',renderFileList));
els.createFile.addEventListener('click',createFile);els.createFolder.addEventListener('click',createFolder);
els.managerAddFiles.addEventListener('click',()=>{els.managerFilesInput.value='';els.managerFilesInput.click();});
els.managerAddFolder.addEventListener('click',()=>{els.managerFolderInput.value='';els.managerFolderInput.click();});
els.managerFilesInput.addEventListener('change',()=>{const files=Array.from(els.managerFilesInput.files||[]);els.managerFilesInput.value='';stageManagerFiles(files,false);});
els.managerFolderInput.addEventListener('change',()=>{const files=Array.from(els.managerFolderInput.files||[]);els.managerFolderInput.value='';stageManagerFiles(files,true);});
els.managerUploadSelectAll.addEventListener('change',()=>{state.managerUploadRows.forEach(row=>row.checked=els.managerUploadSelectAll.checked&&!row.tooLarge);renderManagerUploadReview();});
els.managerUploadList.addEventListener('change',event=>{const input=event.target.closest('[data-manager-upload-index]');if(!input)return;const row=state.managerUploadRows[Number(input.dataset.managerUploadIndex)];if(row)row.checked=input.checked;renderManagerUploadReview();});
els.queueManagerUploads.addEventListener('click',queueManagerUpload);els.clearManagerUploads.addEventListener('click',clearManagerUploadStage);els.closeManagerUpload.addEventListener('click',clearManagerUploadStage);
els.replaceFileInput.addEventListener('change',()=>{const file=els.replaceFileInput.files?.[0];els.replaceFileInput.value='';void uploadReplacement(file);});
window.addEventListener('ghpm:editor-state',event=>{const detail=event.detail||{};if(detail.value!==undefined)els.previewContent.value=detail.value;els.editorLanguage.textContent=detail.language||'Plain text';els.editorPosition.textContent=`Ln ${detail.line||1}, Col ${detail.column||1}`;const chars=detail.charLength||0,tooLarge=chars>MAX_EDIT_FILE_BYTES;els.saveFileEdit.disabled=!canWrite()||hasPendingRepoUpload()||!detail.dirty||state.busy||tooLarge;els.editorStatus.textContent=tooLarge?'Editor save limit is about 10 MB of text. Reduce the file or use Replace to upload a file under the per-file limit.':hasPendingRepoUpload()?'A project upload for this repository is queued/running. Save after it finishes to avoid commit conflicts.':detail.dirty?`Unsaved changes · about ${formatSize(chars)} · Ctrl/Cmd+S to commit`:'No unsaved changes · search, edit, then save to commit on GitHub.';});
window.addEventListener('ghpm:editor-save',()=>{if(!els.filePreviewPanel.hidden&&!els.saveFileEdit.disabled)void saveEditedFile();});
els.editorFindReplace.addEventListener('click',()=>window.GHPMCodeEditor?.findReplace());
els.editorWordWrap.addEventListener('change',()=>window.GHPMCodeEditor?.setWrapping(els.editorWordWrap.checked));
els.editorCopyPath.addEventListener('click',async()=>{if(!state.editorPath)return;try{await navigator.clipboard.writeText(state.editorPath);showNotice(els.managerNotice,`Copied ${state.editorPath}.`,'success');}catch{showNotice(els.managerNotice,'Clipboard access was denied by the browser.','error');}});
els.editorDownload.addEventListener('click',()=>{if(!state.editorPath)return;const blob=new Blob([window.GHPMCodeEditor?.getValue()??els.previewContent.value],{type:'text/plain;charset=utf-8'});const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=state.editorPath.split('/').pop();link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);});
els.saveFileEdit.addEventListener('click',saveEditedFile);
els.selectVisible.addEventListener('change',()=>{const query=(els.fileSearch.value||'').trim().toLowerCase(),type=els.fileTypeFilter.value;let files=query?state.files.filter(file=>file.path.toLowerCase().includes(query)):directEntries(state.currentDir).files;const kind=file=>{const ext=file.path.split('.').pop().toLowerCase();if(/^(js|jsx|ts|tsx|mjs|cjs|py|java|c|h|cpp|go|rs|php|rb|swift|kt|vue|svelte)$/.test(ext))return'code';if(/^(txt|md|mdx|json|jsonc|yml|yaml|toml|xml|csv|log|ini|env|sql|sh|bash)$/.test(ext))return'text';if(/^(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/.test(ext))return'image';return'other';};if(type!=='all')files=files.filter(file=>kind(file)===type);files.forEach(file=>els.selectVisible.checked?state.selectedPaths.add(file.path):state.selectedPaths.delete(file.path));renderFileList();});
els.deleteSelected.addEventListener('click',()=>deletePaths([...state.selectedPaths],`Delete ${state.selectedPaths.size} selected file${state.selectedPaths.size===1?'':'s'} from ${state.selectedRepo?.full_name}?`));
els.deleteAll.addEventListener('click',deleteAllContents);els.closePreview.addEventListener('click',()=>{if(editorIsDirty()&&!window.confirm(`Discard unsaved changes to “${state.editorPath}”?`))return;els.filePreviewPanel.hidden=true;state.editorPath=null;state.editorSha=null;state.editorOriginalContent='';state.editorLoadSequence++;});

let deferredInstallPrompt=null;
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstallPrompt=event;});
window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;document.querySelectorAll('[data-install-app]').forEach(button=>{button.innerHTML='<span class="io-icon io-check"></span>Installed';button.disabled=true;});});
document.querySelectorAll('[data-install-app]').forEach(button=>button.addEventListener('click',async()=>{
  if(deferredInstallPrompt){deferredInstallPrompt.prompt();const choice=await deferredInstallPrompt.userChoice;deferredInstallPrompt=null;if(choice.outcome==='accepted')return;}
  const ua=navigator.userAgent;
  let instructions='In Chrome or Edge, open the browser menu and choose Install app or Install this site as an app.';
  if(/iPhone|iPad|iPod/i.test(ua))instructions='In Safari, tap Share, then Add to Home Screen.';
  else if(/Macintosh/i.test(ua)&&/Safari/i.test(ua)&&!/Chrome|Chromium/i.test(ua))instructions='In Safari, choose File, then Add to Dock.';
  const notice=els.loginScreen.hidden?els.homeNotice:els.loginNotice;
  showNotice(notice,instructions,'info');
}));
window.GHPMAccounts={snapshot:()=>({accounts:accountPublicList(),activeAccountId:state.activeAccountId,addingAccount:state.addingAccount,busy:state.busy}),switchAccount,addAccount,cancelAddAccount};
els.activeAccountSelect.addEventListener('change',()=>switchAccount(els.activeAccountSelect.value));
els.addAccountButton.addEventListener('click',()=>state.addingAccount?cancelAddAccount():addAccount());
notifyAccounts();
initializeVault();
