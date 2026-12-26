//! A hosted upload is a private copy. Its source ID never selects a workspace
//! project. The server owns the file and binds the preview to a live session.
use super::{Checked, TOTAL, media, read_scenes, transfer_header};
use crate::{
    Account, Caller,
    Error::{Conflict, Forbidden, Invalid},
    Result, Role, Store, access,
    model::Project,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, Take},
};
use uuid::Uuid;

/// A checked transfer retains the file and header, never the scene list.
pub struct PagedImport {
    file: File,
    digest: [u8; 32],
    project: Project,
    scenes: usize,
    lines: usize,
    choices: usize,
    media: Option<media::Summary>,
}

// Hash exactly the bytes fed to the parser in both passes. A changed or
// truncated upload must not publish a different script under a previewed ID.
struct Upload<'a> {
    file: Take<&'a mut File>,
    digest: Sha256,
}

impl Read for Upload<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.file.read(buf)?;
        self.digest.update(&buf[..n]);
        Ok(n)
    }
}

fn inspect<T>(
    file: &mut File,
    parse: impl FnOnce(&mut BufReader<Upload<'_>>) -> Result<T>,
) -> Result<(T, [u8; 32])> {
    let invalid = Invalid("Cannot read the script upload");
    let too_large = Invalid("Script upload exceeds the size limit");
    if file.metadata().map_err(|_| invalid)?.len() > PagedImport::MAX_BYTES {
        return Err(too_large);
    }
    file.rewind()
        .map_err(|_| Invalid("Cannot rewind the script upload"))?;
    let mut input = BufReader::new(Upload {
        file: file.take(PagedImport::MAX_BYTES + 1),
        digest: Sha256::new(),
    });
    let result = parse(&mut input)?;
    let upload = input.into_inner();
    if upload.file.limit() == 0 {
        return Err(too_large);
    }
    Ok((result, upload.digest.finalize().into()))
}

impl PagedImport {
    /// Includes the transfer envelope and CRLF terminators, even when the
    /// underlying canonical project is at the 1 GiB limit.
    pub const MAX_BYTES: u64 = TOTAL as u64 + 64 * 1024;

    /// Check every record and cross-scene reference outside the workspace lock.
    pub fn read(mut file: File) -> Result<Self> {
        let ((mut checked, choices, media), digest) = inspect(&mut file, |input| {
            let (mut project, count, bundled) = transfer_header(input)?;
            let media = bundled
                .then(|| media::read(input, &project, None))
                .transpose()?;
            project.id = Uuid::new_v4().to_string();
            let size = project.encoded()?.len();
            let mut checked = Checked::new(project, size)?;
            let mut choices = 0;
            read_scenes(input, &mut checked, count, |scene, _| {
                choices += scene.choices.len();
                Ok(())
            })?;
            Ok((checked, choices, media))
        })?;
        let scenes = checked.project.scenes.len();
        checked.project.scenes = Vec::new();
        Ok(Self {
            file,
            digest,
            project: checked.project,
            scenes,
            lines: checked.lines - choices,
            choices,
            media,
        })
    }
}

impl Store {
    fn import_caller<'a>(
        &self,
        user: Option<&'a Account>,
        directory: Option<&[Account]>,
    ) -> Result<Caller<'a>> {
        if user.is_some_and(|actor| actor.role == Role::Reviewer) {
            return Err(Forbidden);
        }
        if let Some(accounts) = directory {
            let actor = user.ok_or(Forbidden)?;
            access::validate_directory(actor, accounts)?;
            if !self.is_managed()? {
                return Err(Forbidden);
            }
            Ok(Caller::Managed(actor))
        } else {
            self.require_unmanaged()?;
            Ok(user.map_or(Caller::Shared, Caller::Named))
        }
    }

    /// Preview only the uploaded script. Media checks use the current grants.
    pub fn preview_paged_import(
        &self,
        user: Option<&Account>,
        directory: Option<&[Account]>,
        import: &PagedImport,
    ) -> Result<Value> {
        let tx = self.begin("get")?;
        let caller = self.import_caller(user, directory)?;
        if import.media.is_none() {
            self.check_import_target(&import.project, caller)?;
        } else if self
            .load_head(&import.project.id, 0, crate::storage::Commit::Save)?
            .is_some()
        {
            return Err(Conflict);
        }
        tx.commit()?;
        let mut preview = json!({
            "id": import.project.id, "title": import.project.title,
            "scenes": import.scenes, "lines": import.lines, "choices": import.choices,
            "assets": import.project.assets.as_ref().map_or(0, Vec::len),
        });
        if let Some(summary) = &import.media {
            preview["media"] = json!(summary);
        }
        Ok(preview)
    }

    /// Recheck workspace mode, actor and media in the same transaction as the
    /// new revision. Hold the server's live session guard through commit.
    pub fn apply_paged_import<G>(
        &mut self,
        user: Option<&Account>,
        directory: Option<&[Account]>,
        import: &mut PagedImport,
        active: impl FnOnce() -> Option<G>,
    ) -> Result<Value> {
        let tx = self.begin("save")?;
        let caller = self.import_caller(user, directory)?;
        let (id, digest) = inspect(&mut import.file, |input| {
            let (mut project, count, bundled) = transfer_header(input)?;
            if bundled != import.media.is_some() {
                return Err(Conflict);
            }
            if bundled {
                media::read(input, &project, Some((self, caller)))?;
            }
            project.id.clone_from(&import.project.id);
            self.write_paged_import(project, count, input, caller)
        })?;
        if digest != import.digest {
            return Err(Conflict);
        }
        let _session = active().ok_or(Forbidden)?;
        tx.commit()?;
        Ok(json!({"id": id}))
    }
}
