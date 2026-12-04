use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
pub struct CancelRegistry {
    inner: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl CancelRegistry {
    pub fn register(&self, run_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.inner
            .lock()
            .unwrap()
            .insert(run_id.to_string(), flag.clone());
        flag
    }

    pub fn unregister(&self, run_id: &str) {
        self.inner.lock().unwrap().remove(run_id);
    }

    pub fn fire(&self, run_id: &str) {
        if let Some(flag) = self.inner.lock().unwrap().get(run_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    pub fn in_flight(&self) -> Vec<String> {
        self.inner.lock().unwrap().keys().cloned().collect()
    }
}
